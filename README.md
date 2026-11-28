# 🎲 D&D Soundboard

A simple web soundboard for tabletop sessions. You upload MP3s once, and they're stored in your own Supabase project, so they're available from any device you sign in on. It's plain HTML, CSS and JS, with no build step.

## Features
- **Three sound types**
  - 🎵 **Music**: only one track plays at a time. Starting another crossfades into it. Click a playing track to fade it out.
  - 🌲 **Ambience**: stack as many as you like (rain + campfire + crowd). Click to toggle on and off.
  - 💥 **Sound effect**: one-shot, and repeated clicks overlap. If you tick Loop, it becomes a toggle instead.
- **Sections** (Tavern, Combat, Dungeon…), plus a color, hotkey, volume and loop setting per button
- **Master volume**, and **Stop all** (or press `Esc`) to fade everything out
- Upload with the button, or drag and drop files anywhere on the page. Tracks longer than 45 seconds default to looping music, and shorter ones to sound effects. You can change this in Edit mode.

## Setup (about 10 minutes)

### 1. Create the Supabase project
1. Sign up at [supabase.com](https://supabase.com) and create a new project. The free plan is fine.
2. Open **SQL Editor → New query**, paste in the contents of [`setup.sql`](setup.sql), and click **Run**.

### 2. Create your login
1. Go to **Authentication → Users → Add user → Create new user**. Enter your email and a password, and tick **Auto Confirm User**.
2. Go to **Authentication → Sign In / Providers** and turn **off** "Allow new users to sign up". This means only accounts you create can log in. The app has no sign-up form, but this closes the API route as well.

### 3. Configure the app
Open **Project Settings → API Keys** (or the **Connect** button). Copy the **Project URL** and the **publishable** key (or the legacy `anon` key) into `config.js`.
The publishable key is safe to expose, because your data is protected by your login and by the security rules in `setup.sql`. Never put the `service_role` or secret key in here.

### 4. Host it on your subdomain
Any static host works. Two easy options:

**Cloudflare Pages** (good if your domain's DNS is already on Cloudflare)
1. Push this folder to its own GitHub repo.
2. Cloudflare dashboard → **Workers & Pages → Create → Pages → Connect to Git**, and pick the repo. Leave the build command empty and set the output directory to `/`.
3. In the project, go to **Custom domains → Set up a domain** and enter e.g. `sounds.yourdomain.com`.

**GitHub Pages**
1. Push this folder to its own GitHub repo. In the repo, go to **Settings → Pages → Deploy from branch** (`main`, `/ root`).
2. Under **Custom domain**, enter `sounds.yourdomain.com`.
3. At your DNS provider, add a `CNAME` record: `sounds` → `<your-github-username>.github.io`.

To try it locally first, run `python3 -m http.server 8000` in this folder and open http://localhost:8000.

## Good to know
- **Free plan limits:** 1 GB of file storage, 50 MB per file, and 5 GB of downloads per month. Each sound is downloaded once per browser session, then played from memory, so replays don't count. 128 kbps MP3s are about 1 MB per minute.
- **Inactive projects get paused:** Supabase pauses free projects after about a week with no activity. If that happens, click **Restore** in the dashboard. Your files are kept.
- The first time you click a sound in a session there's a short delay while it downloads. After that, it plays instantly.
- iPhone and iPad Safari ignore volume sliders, so sounds play at full volume there. Everything else works.
