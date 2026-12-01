const router = require('express').Router();
const { z } = require('zod');
const prisma = require('../../config/prisma');
const { requireAuth, requireRoles, requirePermission } = require('../../middleware/auth');
const { normalizePhone } = require('../../utils/phone');
const realtimeService = require('../realtime/realtime.service');

const memberSchema = z.object({
  firstName: z.string().min(1, 'First name is required'),
  lastName: z.string().min(1, 'Last name is required'),
  email: z.string().email().optional().or(z.literal('')),
  phone: z.string().optional(),
  gender: z.string().optional(),
  address: z.string().optional(),
  category: z.string().optional(),
  role: z.string().optional(),
  guardian: z.string().optional(),
  dateOfBirth: z.string().optional(),
  anniversary: z.string().optional(),
  householdId: z.string().optional(),
  photoUrl: z.string().optional().nullable()
});

function parseOptionalDate(val) {
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number);
    const dateObj = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return isNaN(dateObj.getTime()) ? null : dateObj;
  }
  const d = new Date(trimmed);
  return isNaN(d.getTime()) ? null : d;
}

// In-memory cache to prevent repeated database egress round-trips
let membersListCache = {
  data: null,
  timestamp: 0,
  ttlMs: 30000 // 30 seconds TTL
};

function invalidateMembersCache() {
  membersListCache.data = null;
  membersListCache.timestamp = 0;
}

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();

    // Serve from in-memory cache for unfilted requests within TTL
    if (!q && membersListCache.data && (Date.now() - membersListCache.timestamp < membersListCache.ttlMs)) {
      return res.json(membersListCache.data);
    }

    const where = { active: true, deletedAt: null };
    if (q) {
      const norm = normalizePhone(q);
      const orList = [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q } },
        { email: { contains: q, mode: 'insensitive' } }
      ];
      if (norm && norm !== q) {
        orList.push({ phone: { contains: norm } });
      }
      where.OR = orList;
    }

    const rows = await prisma.member.findMany({
      where,
      take: 500,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        gender: true,
        address: true,
        category: true,
        role: true,
        guardian: true,
        dateOfBirth: true,
        anniversary: true,
        photoUrl: true,
        active: true,
        householdId: true,
        createdAt: true,
        updatedAt: true
      },
      orderBy: [
        { firstName: 'asc' },
        { lastName: 'asc' }
      ]
    });

    const memberIds = rows.map(r => r.id);
    const guestLogs = await prisma.auditLog.findMany({
      where: {
        action: 'VISITOR_REGISTRATION',
        entityId: { in: memberIds }
      },
      select: { entityId: true }
    });
    const guestIds = new Set(guestLogs.map(l => l.entityId));

    const result = rows.map(r => {
      const catLower = (r.category || '').toLowerCase();
      const roleLower = (r.role || '').toLowerCase();
      const hasVisitorCat = catLower.includes('visitor') || catLower.includes('guest');
      const hasVisitorRole = roleLower.includes('visitor') || roleLower.includes('first timer') || roleLower.includes('first-timer');

      const isExplicitMember = (!hasVisitorCat && !hasVisitorRole) &&
        (['adult', 'child', 'youth'].includes(catLower) ||
         ['member', 'child / sunday school', 'youth / teen', 'worker / usher', 'choir / praise', 'youth leader', 'minister / deacon', 'elder / pastor'].includes(roleLower));

      const isGuest = !isExplicitMember && (
        guestIds.has(r.id) ||
        hasVisitorCat ||
        hasVisitorRole
      );

      return {
        ...r,
        isGuest: Boolean(isGuest),
        category: isGuest ? (r.category || 'Visitor / Guest') : (r.category || 'Adult'),
        role: isGuest ? (r.role || 'Visitor / First Timer') : (r.role || 'Member')
      };
    });

    if (!q) {
      membersListCache.data = result;
      membersListCache.timestamp = Date.now();
    }

    res.json(result);
  } catch (e) {
    next(e);
  }
});

async function uploadToSupabaseStorageIfBase64(photoData, memberIdHint = 'avatar') {
  if (!photoData || typeof photoData !== 'string' || !photoData.startsWith('data:')) {
    return photoData || null;
  }

  const supabaseUrl = process.env.SUPABASE_URL || 'https://voruwyxpzgxwcovghaoq.supabase.co';
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  const bucketName = process.env.SUPABASE_STORAGE_BUCKET || 'member-photos';

  if (!supabaseKey) return photoData;

  try {
    const matches = photoData.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
    if (!matches || matches.length !== 3) return photoData;

    const contentType = matches[1];
    const buffer = Buffer.from(matches[2], 'base64');
    const ext = contentType.split('/')[1] || 'jpg';
    const cleanFileName = `member_${memberIdHint}_${Date.now()}.${ext}`;

    const uploadRes = await fetch(`${supabaseUrl}/storage/v1/object/${bucketName}/${cleanFileName}`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${supabaseKey}`,
        'Content-Type': contentType,
        'x-upsert': 'true'
      },
      body: buffer
    });

    if (uploadRes.ok) {
      return `${supabaseUrl}/storage/v1/object/public/${bucketName}/${cleanFileName}`;
    }
  } catch (err) {
    console.warn('Supabase storage upload error:', err.message);
  }

  return photoData;
}

router.post('/', requireAuth, requirePermission('members', 'REGISTRATION'), async (req, res, next) => {
  try {
    const b = memberSchema.parse(req.body);
    const normPhone = normalizePhone(b.phone);
    const processedPhoto = await uploadToSupabaseStorageIfBase64(b.photoUrl, 'new');

    const m = await prisma.member.create({
      data: {
        firstName: b.firstName.trim(),
        lastName: b.lastName.trim(),
        email: b.email ? b.email.trim().toLowerCase() : null,
        phone: normPhone || b.phone?.trim() || null,
        gender: b.gender ? b.gender.trim() : null,
        address: b.address ? b.address.trim() : null,
        category: b.category ? b.category.trim() : 'Adult',
        role: b.role ? b.role.trim() : 'Member',
        guardian: b.guardian ? b.guardian.trim() : null,
        dateOfBirth: parseOptionalDate(b.dateOfBirth),
        anniversary: parseOptionalDate(b.anniversary),
        householdId: b.householdId || null,
        photoUrl: processedPhoto ? processedPhoto.trim() : null
      }
    });

    // Audit Log
    try {
      const isVisitor = (b.role && (b.role.toLowerCase().includes('visitor') || b.role.toLowerCase().includes('first timer') || b.role.toLowerCase().includes('first-timer'))) ||
                        (b.category && (b.category.toLowerCase().includes('visitor') || b.category.toLowerCase().includes('guest')));

      if (isVisitor) {
        await prisma.auditLog.create({
          data: {
            actorId: req.user?.userId || null,
            action: 'VISITOR_REGISTRATION',
            entity: 'MEMBER',
            entityId: m.id,
            metadata: {
              name: `${m.firstName} ${m.lastName}`,
              category: m.category,
              role: m.role,
              isGuest: true
            }
          }
        });
      }

      await prisma.auditLog.create({
        data: {
          actorId: req.user?.userId || null,
          action: isVisitor ? 'REGISTER_VISITOR' : 'CREATE_MEMBER',
          entity: 'MEMBER',
          entityId: m.id,
          metadata: { name: `${m.firstName} ${m.lastName}`, category: m.category, role: m.role }
        }
      });
    } catch (e) {}

    try {
      realtimeService.broadcast(isVisitor ? 'VISITOR_REGISTERED' : 'MEMBER_CREATED', {
        memberId: m.id,
        name: `${m.firstName} ${m.lastName}`.trim(),
        category: m.category,
        role: m.role,
        isGuest: Boolean(isVisitor)
      });
    } catch (rErr) {}

    invalidateMembersCache();
    res.status(201).json(m);
  } catch (e) {
    next(e);
  }
});

// Photo Upload Helper - Supports Supabase Storage Bucket or optimized storage
router.post('/upload-photo', requireAuth, requirePermission('members', 'REGISTRATION'), async (req, res, next) => {
  try {
    const { photoData, fileName } = req.body || {};
    if (!photoData || typeof photoData !== 'string') {
      return res.status(400).json({ error: 'Valid photoData is required' });
    }

    const supabaseUrl = process.env.SUPABASE_URL || 'https://voruwyxpzgxwcovghaoq.supabase.co';
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
    const bucketName = process.env.SUPABASE_STORAGE_BUCKET || 'member-photos';

    // If Supabase Storage key is configured, upload directly to the Supabase bucket
    if (supabaseKey && photoData.startsWith('data:')) {
      try {
        const matches = photoData.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
        if (matches && matches.length === 3) {
          const contentType = matches[1];
          const buffer = Buffer.from(matches[2], 'base64');
          const ext = contentType.split('/')[1] || 'jpg';
          const cleanFileName = (fileName || `member_${Date.now()}_${Math.random().toString(36).substring(2, 7)}.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_');

          const uploadRes = await fetch(`${supabaseUrl}/storage/v1/object/${bucketName}/${cleanFileName}`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${supabaseKey}`,
              'Content-Type': contentType,
              'x-upsert': 'true'
            },
            body: buffer
          });

          if (uploadRes.ok) {
            const publicUrl = `${supabaseUrl}/storage/v1/object/public/${bucketName}/${cleanFileName}`;
            return res.json({ success: true, photoUrl: publicUrl });
          }
        }
      } catch (uploadErr) {
        console.warn('Supabase bucket upload attempt failed, falling back to direct photoData storage:', uploadErr.message);
      }
    }

    // Direct return of optimized photoData
    res.json({ success: true, photoUrl: photoData });
  } catch (err) {
    next(err);
  }
});

const updateMemberHandler = async (req, res, next) => {
  try {
    const b = memberSchema.partial().parse(req.body);
    const data = {};
    if (b.firstName !== undefined) data.firstName = b.firstName.trim();
    if (b.lastName !== undefined) data.lastName = b.lastName.trim();
    if (b.email !== undefined) data.email = b.email ? b.email.trim().toLowerCase() : null;
    if (b.phone !== undefined) data.phone = normalizePhone(b.phone) || b.phone?.trim() || null;
    if (b.gender !== undefined) data.gender = b.gender ? b.gender.trim() : null;
    if (b.address !== undefined) data.address = b.address ? b.address.trim() : null;
    if (b.category !== undefined) {
      const catVal = b.category ? b.category.trim() : null;
      if (catVal) data.category = catVal;
    }
    if (b.role !== undefined) {
      const roleVal = b.role ? b.role.trim() : null;
      if (roleVal) data.role = roleVal;
    }
    if (b.guardian !== undefined) data.guardian = b.guardian ? b.guardian.trim() : null;
    if (b.dateOfBirth !== undefined) data.dateOfBirth = parseOptionalDate(b.dateOfBirth);
    if (b.anniversary !== undefined) data.anniversary = parseOptionalDate(b.anniversary);
    if (b.householdId !== undefined) data.householdId = b.householdId || null;
    if (b.photoUrl !== undefined) {
      data.photoUrl = await uploadToSupabaseStorageIfBase64(b.photoUrl, req.params.id);
    }
    // Fetch previous member record to detect visitor-to-member conversion
    let prev = null;
    try {
      prev = await prisma.member.findUnique({
        where: { id: req.params.id },
        select: { category: true, role: true }
      });
    } catch (e) {}

    const finalCat = data.category !== undefined ? data.category : prev?.category;
    let finalRole = data.role !== undefined ? data.role : prev?.role;

    const isFinalVisitorCat = finalCat && (finalCat.toLowerCase().includes('visitor') || finalCat.toLowerCase().includes('guest'));
    const isFinalVisitorRole = finalRole && (finalRole.toLowerCase().includes('visitor') || finalRole.toLowerCase().includes('first timer') || finalRole.toLowerCase().includes('first-timer'));

    // If category is set to a church member category (Adult, Child, Youth) and role is still a visitor role, auto-normalize role to Member
    if (finalCat && ['Adult', 'Child', 'Youth'].includes(finalCat) && !isFinalVisitorCat && (isFinalVisitorRole || !data.role)) {
      finalRole = finalCat === 'Child' ? 'Child / Sunday School' : (finalCat === 'Youth' ? 'Youth / Teen' : 'Member');
      data.role = finalRole;
    }

    const isNowMember = finalCat && ['Adult', 'Child', 'Youth'].includes(finalCat) && !isFinalVisitorCat && (!finalRole || !finalRole.toLowerCase().includes('visitor'));

    const m = await prisma.member.update({
      where: { id: req.params.id },
      data
    });

    // If converted to a full member, remove old VISITOR_REGISTRATION audit logs so legacy queries do not re-flag as guest
    if (isNowMember) {
      try {
        await prisma.auditLog.deleteMany({
          where: {
            action: 'VISITOR_REGISTRATION',
            entityId: m.id
          }
        });
      } catch (e) {}
    }

    // Audit Log
    try {
      await prisma.auditLog.create({
        data: {
          actorId: req.user?.userId || null,
          action: 'UPDATE_MEMBER',
          entity: 'MEMBER',
          entityId: m.id,
          metadata: { name: `${m.firstName} ${m.lastName}`, convertedToMember: isNowMember }
        }
      });
    } catch (e) {}

    try {
      if (isNowMember) {
        realtimeService.broadcast('MEMBER_CONVERTED', {
          memberId: m.id,
          name: `${m.firstName} ${m.lastName}`.trim(),
          category: m.category,
          role: m.role,
          member: m
        });
      }
      realtimeService.broadcast('MEMBER_UPDATED', {
        memberId: m.id,
        name: `${m.firstName} ${m.lastName}`.trim(),
        category: m.category,
        role: m.role,
        isGuest: !isNowMember && isFinalVisitorCat,
        member: m
      });
    } catch (rErr) {}

    invalidateMembersCache();
    res.json(m);
  } catch (e) {
    next(e);
  }
};

router.put('/:id', requireAuth, requirePermission('members', 'REGISTRATION'), updateMemberHandler);
router.patch('/:id', requireAuth, requirePermission('members', 'REGISTRATION'), updateMemberHandler);

// Soft Delete to safeguard historical attendance and reporting data
router.delete('/:id', requireAuth, requirePermission('members'), async (req, res, next) => {
  try {
    const member = await prisma.member.findUnique({ where: { id: req.params.id } });
    if (!member) return res.status(404).json({ error: 'Member not found' });

    await prisma.member.update({
      where: { id: req.params.id },
      data: { active: false, deletedAt: new Date() }
    });

    // Audit Log
    try {
      await prisma.auditLog.create({
        data: {
          actorId: req.user?.userId || null,
          action: 'DELETE_MEMBER',
          entity: 'MEMBER',
          entityId: req.params.id,
          metadata: { deletedName: `${member.firstName} ${member.lastName}` }
        }
      });
    } catch (e) {}

    try {
      realtimeService.broadcast('MEMBER_DELETED', {
        memberId: req.params.id,
        deletedName: `${member.firstName} ${member.lastName}`.trim()
      });
    } catch (rErr) {}

    invalidateMembersCache();
    res.json({ success: true, message: 'Member archived successfully (historical attendance preserved)' });
  } catch (e) {
    next(e);
  }
});

router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const m = await prisma.member.findUnique({
      where: { id: req.params.id },
      include: { household: true, attendance: { take: 20, orderBy: { checkedInAt: 'desc' } } }
    });
    if (!m) return res.status(404).json({ error: 'Member not found' });
    res.json(m);
  } catch (e) {
    next(e);
  }
});

module.exports = router;
