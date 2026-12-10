# Novera

Novera is a personal team and order management portal. It is intended for the repository owner's private, non-commercial use.

## Deployment

1. Create a Supabase project for your own data.
2. Apply the SQL baseline and the migrations in `supabase/migrations/` in the documented order. Review each migration before applying it.
3. In GitHub repository **Settings → Secrets and variables → Actions**, add:
   - `SUPABASE_URL`: your Supabase project URL.
   - `SUPABASE_ANON_KEY`: your Supabase publishable/anon key. Never use a service-role or secret key.
4. In **Settings → Pages**, choose **GitHub Actions** as the build and deployment source.
5. Push to `main`. The workflow runs the test suite, generates `js/config.js` from repository secrets, and deploys the static site.

The generated `js/config.js` is intentionally excluded from source control. The shop page uses the same generated configuration.

## Local tests

Requires Node.js 20 or newer. Run `npm ci`, then `npm test`.

## Attribution and license

This project contains adapted material under **Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0)**. Original attribution to 秋洛 (QiuLuo) is retained in `LICENSE`. Changes have been made for this Novera distribution. The applicable license prohibits commercial use and requires adaptations to be shared under the same license. See [`LICENSE`](LICENSE) and <https://creativecommons.org/licenses/by-nc-sa/4.0/>.

Novera is a rebranded personal distribution; the internal JavaScript namespace remains `Aoi` to preserve compatibility across modules and tests.
