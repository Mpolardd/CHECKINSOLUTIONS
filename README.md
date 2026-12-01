# CHECKINSOLUTIONS
### Solutions Faith Ministry International — Church Management System

Full-stack Church Management & Attendance Kiosk System built for Solutions Faith Ministry International.

## ✨ Modules & Interfaces
- **Administration Portal** (`/admin.html`): Attendance tracking, attendee demographics, member directory, service & custom program manager, sub-admin staff privilege controls.
- **Self-Service Check-In Kiosk** (`/checkin.html`): Fast phone/name member lookup, live service flyer display, multi-family check-in, real-time Sunday/Wednesday/Friday schedules.
- **Treasury Portal** (`/finance.html`): Mobile-responsive vertical step-by-step financial entries, multi-category collection (Tithes, Offerings, Seeds, Building, Thanksgiving), payment breakdowns, immutable posting.
- **Secure Backend API**: Node.js + Express + Prisma + PostgreSQL + JWT Authentication & crypto-hardened token verification.

## 🚀 Quick Start

1. **Configure Environment**:
   ```bash
   cp backend/.env.example backend/.env
   ```
2. **Install Dependencies**:
   ```bash
   cd backend && npm install
   cd ../web && npm install
   ```
3. **Database Setup** (only against a local or new database — `backend/.env` may point at the live one):
   ```bash
   cd backend
   npx prisma generate
   npx prisma migrate deploy
   npm run seed
   ```
4. **Run Application** (API and website together; never touches the database schema):
   ```bash
   ./start.sh
   ```
   - **Backend API**: `http://localhost:4000`
   - **Web Application**: `http://localhost:5173`
     - Kiosk: `http://localhost:5173/checkin` (or `http://localhost:5173/`)
     - Admin Portal: `http://localhost:5173/admin`
     - Treasury Portal: `http://localhost:5173/finance`

## 🧪 Tests

The test suite creates and deletes members, so it only runs against a separate database:
```bash
cd backend
TEST_DATABASE_URL=postgresql://…your-test-db… npm test
```

## 🛠 Scripts

One-off data imports live in `backend/scripts/` (e.g. `node scripts/import_csv_report_members.js path/to/report.csv`).

## ☁️ Deploying to Vercel

Set these environment variables in Vercel: `DATABASE_URL`, `DIRECT_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CRON_SECRET` (required for the daily reminder and monthly report jobs), and the Arkesel/Supabase keys from `backend/.env.example`.


1. **Push to GitHub**: This repository is already connected to [https://github.com/Mpolardd/CHECKINSOLUTIONS](https://github.com/Mpolardd/CHECKINSOLUTIONS).
2. **Import into Vercel**:
   - Go to [vercel.com](https://vercel.com) and click **"Add New Project"**.
   - Select the `CHECKINSOLUTIONS` repository.
   - **Framework Preset**: Vite
   - **Root Directory**: Select `web` (or leave default `./` as both root and web have `vercel.json` pre-configured).
   - Click **"Deploy"**.
3. **Clean URLs Out-of-the-Box**:
   - Vercel will automatically serve `/admin`, `/finance`, and `/checkin` cleanly without any `.html` extensions.
