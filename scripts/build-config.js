// Generate js/config.js from GitHub Actions secrets; never commit the generated file.
const fs = require('fs');
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_ANON_KEY;
if (!url || !key) {
  console.error('Missing SUPABASE_URL / SUPABASE_ANON_KEY environment variables');
  process.exit(1);
}
if (!/^https:\/\/.+\.supabase\.co$/.test(url)) {
  console.error('SUPABASE_URL must be a Supabase HTTPS project URL');
  process.exit(1);
}
const config = { SUPABASE_URL: url, SUPABASE_ANON_KEY: key };
fs.writeFileSync('js/config.js',
  'window.Aoi = window.Aoi || {};\n' +
  'Aoi.config = ' + JSON.stringify(config, null, 2) + ';\n' +
  'Aoi.db = window.supabase.createClient(Aoi.config.SUPABASE_URL, Aoi.config.SUPABASE_ANON_KEY);\n'
);
console.log('Generated js/config.js');
