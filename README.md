# UTG Connect — MERN first release

A responsive, original campus marketplace and campus update hub for the University of The Gambia. This is a runnable source project, not a deployed site.

## Included
- Email/password registration with six-digit email code (server-side three-minute expiry, five attempts, 30-second resend cooldown). Student emails matching their initials + configured number of digits + `@utg.edu.gm` are automatically approved after email verification. All other applicants, including vendor and association accounts, wait for an administrator.
- Admin approval queue; approved associations may publish only to their own school. Admins can publish university-wide events.
- Products and services, four user-uploaded photos, GMD prices, payment method options, WhatsApp contact, scheduling, search and filters, saved items, listing ownership, mark sold and withdraw.
- Campus events, deadlines, calendars, saving. Browser app icon/manifest. No private chat, card/bank processing, full council directory, push alerts, offline data sync, or ratings in this release.
- A responsive login/sign-up screen designed for a faded background image. Add a permission-cleared campus photo as `frontend/public/campus.jpg` before production. **Until a photo is provided, the background is a soft green gradient.**

## Architecture
```
Browser -> Vercel (React + Vite) -> /api proxy -> Render (Node/Express)
                                           -> MongoDB Atlas (users, sessions, OTPs, listings, photos, events, saves, reports)
                                           -> Brevo or Resend (verification and reset email)
```
Photos are resized, stripped of metadata, converted to WebP and stored in separate MongoDB media documents. For a large production deployment move images to dedicated object storage and implement quotas/retention.

## Run locally
1. Use Node.js 24 and npm. Create or connect a development MongoDB database.
2. From `backend`, copy `.env.example` to `.env`, configure `MONGODB_URI`, and run `npm ci && npm run dev`.
3. From `frontend`, run `npm ci && npm run dev`. Open the URL Vite displays (default http://localhost:5173). The dev server proxies /api to port 4000.
4. **Development only:** with `REQUIRE_EMAIL_VERIFICATION=false`, use code 123456 to exercise signup. This is blocked in production and does not verify identity. Use an email matching your chosen initials/digit length to exercise automatic student approval. To test real email and admin approvals, configure Brevo or Resend and enable verification.
5. In production, set `UTG_ID_DIGITS=8` as confirmed: two initials and exactly eight digits, e.g. de22316066@utg.edu.gm.

## Deployment: GitHub → Render → Vercel
1. Put this project in a private GitHub repository, excluding .env and node_modules as configured. Authorise Vercel and Render to access that repository. Do not paste passwords or API keys into chat.
2. On MongoDB Atlas, create a cluster and a dedicated database user with read/write access to only the UTG Connect database (utg_connect). Allow the backend's authorised network egress via Atlas Network Access. Never distribute the database connection string in frontend code.
3. On Brevo, verify your sender email, enable transactional email, and generate an API key. Brevo may substitute a compliant sending address for free Gmail senders, so verify delivery to real student addresses before launch. Resend with a verified sending domain is also supported.
4. On Render, create a Web Service from the GitHub project. Set Root Directory to `backend`, language Node, Build Command `npm ci`, Start Command `npm start`, Health Check Path `/api/v1/health`, and select the Free instance for development/testing. In Atlas allowlist the service’s outbound CIDR ranges (Render service Connect → Outbound); avoid allowing all addresses. Set these variables in Render, not in Vercel:
   - NODE_ENV=production
   - MONGODB_URI=the MongoDB connection string
   - MONGODB_DB=utg_connect
   - WEB_ORIGIN=https://your-vercel-project.vercel.app (exact final HTTPS origin)
   - OTP_SECRET=a generated random secret (at least 32 characters; keep private)
   - REQUIRE_EMAIL_VERIFICATION=true
   - EMAIL_PROVIDER=brevo
   - BREVO_API_KEY=your private Brevo API key
   - EMAIL_FROM=your-verified-sender@example.com
   - Optional Resend alternative: EMAIL_PROVIDER=resend, RESEND_API_KEY=your private key, EMAIL_FROM=UTG Connect <your-verified-domain-sender@example.com>
   - ADMIN_EMAILS=your administrator email address (must verify the code on signup)
   - UTG_ID_DIGITS=8
5. Copy Render's public HTTPS backend domain. In the frontend directory run `node configure-vercel.mjs https://the-actual-backend-domain` and commit frontend/vercel.json to the repository. Do not commit credentials.
6. Import the same repository in Vercel; set root to frontend, framework Vite, install npm ci, build npm run build, output dist. URL must match Render WEB_ORIGIN. Deploy or redeploy the backend with the final origin.
7. Register using the configured admin email and complete its email code. Never share it. Verify admin access, legitimate student approval, vendor/association pending approvals, invalid/expired code rejection, listings, photos after refresh, ownership restrictions, and HTTP-only cookie handling on desktop and mobile before opening signups broadly.

## Environment and readiness
The frontend builds; the backend can launch only with a reachable MongoDB instance. Production signup additionally requires working Brevo or Resend configuration. The source was prepared before deployment; end-to-end production email delivery and live database access still need validation. Final approval flow and campus photo must be validated before public use. Security review, moderation operational process, data retention, accessibility and mobile network tests remain production launch gates.
