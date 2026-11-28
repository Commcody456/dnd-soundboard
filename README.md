# 🎲 D&D Soundboard

A simple web soundboard for tabletop sessions. You upload MP3s once, and they're stored in your own Supabase project, so they're available from any device you sign in on. It's plain HTML, CSS and JS, with no build step.

## Features
- **🎵 Music panel**
  - **Music**: only one track plays at a time. Starting another crossfades into it, and clicking a playing track fades it out. Music loops by default, and loops are seamless: the last 4 seconds fade out while the start fades back in.
  - **🌙 Fade out**: slowly fades out everything in the Music panel over 10 seconds.
  - **Ambience** (optional type, set in Edit mode): layers on top of music, e.g. rain + campfire. Click to toggle it on and off.
- **💥 Sound Effects panel**: one-shot sounds. Repeated clicks overlap, and they never loop.
  - **🎲 Random**: turn it on, click the effects you want (owl hoots, distant thunder, creaking doors…), then turn it off again. One of them will play at a random moment every 2–5 minutes, never the same one twice in a row. You can change the range, and Pause or Clear the rotation, from the bar that appears. A countdown shows when the next one is due. Each random play uses a slightly different volume (60–100%) so repeats sound natural. The rotation is remembered in your browser, so a reload keeps it.
- Each panel has its own **⬆ Add** button, and you can also drag MP3s onto a panel to upload.
- In ✏️ Edit mode you can set a name, sub-section (Tavern, Combat…), color, hotkey and volume for each button.
- **Master volume**, and **Stop all** (or press `Esc`) to stop everything quickly.

## Setup (about 10 minutes)

### 1. Create the Supabase project
1. Sign up at [supabase.com](https://supabase.com) and create a new project. The free plan is fine.
2. Open **SQL Editor → New query**, paste in the contents of [`setup.sql`](setup.sql), and click **Run**.

### 2. Create your login
1. Go to **Authentication → Users → Add user → Create new user**. Enter your email and a password, and tick **Auto Confirm User**.
2. Go to **Authentication → Sign In / Providers** and turn **off** "Allow new users to sign up". This means only accounts you create can log in. The app has no sign-up form, but this closes the API route as well.

### 3. Configure the app
Open **Project Settings → API Keys** (or the **Connect** button). Copy the **Project URL** and the **publishable** key into `public/config.js`.
The publishable key is safe to expose, because your data is protected by your login and by the security rules in `setup.sql`. Never put the secret or `service_role` key in here.

### 4. Host it on your subdomain (Cloudflare Workers)
1. Cloudflare dashboard → **Workers & Pages → Create → Import a repository**, then pick this repo.
2. Keep the defaults (build command empty, deploy command `npx wrangler deploy`) and click **Deploy**. `wrangler.jsonc` tells Cloudflare to serve the `public/` folder.
3. In the Worker, go to **Settings → Domains & Routes → Add → Custom domain** and enter e.g. `sounds.yourdomain.com`. Cloudflare creates the DNS record for you.

Every push to `main` redeploys automatically.

To try it locally first, run `python3 -m http.server 8000` inside `public/` and open http://localhost:8000.

## Good to know
- **Free plan limits:** 1 GB of file storage, 50 MB per file, and 5 GB of downloads per month. Each sound is downloaded once per browser session, then played from memory, so replays don't count. 128 kbps MP3s are about 1 MB per minute.
- **Inactive projects get paused:** Supabase pauses free projects after about a week with no activity. If that happens, click **Restore** in the dashboard. Your files are kept.
- The first time you click a sound in a session there's a short delay while it downloads. After that, it plays instantly.
- iPhone and iPad Safari ignore volume sliders, so sounds play at full volume there. Everything else works.
