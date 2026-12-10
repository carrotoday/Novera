# Contributing

Novera is maintained for personal, non-commercial use. Contributions should preserve the existing architecture and the applicable CC BY-NC-SA 4.0 license.

## Development

1. Use Node.js 20 or newer.
2. Install dependencies with `npm ci`.
3. Run the full test suite with `npm test` before submitting changes.
4. Include or update tests for behavior changes.
5. Keep credentials, private data, and generated `js/config.js` out of version control.

## Architecture

- `index.html` and `shop.html`: browser entry points.
- `css/`: application styles.
- `js/`: application modules. The internal `Aoi` namespace is retained for compatibility.
- `supabase/`: database migrations and supporting configuration.
- `scripts/build-config.js`: generates the runtime Supabase config from environment variables.
- `tests/`: Vitest tests.
- `relay/`: optional relay service examples; configure them with your own environment variables.

## Security

- Never commit service-role keys, access tokens, passwords, or private customer data.
- The browser may use only a Supabase publishable/anon key with correctly configured Row Level Security.
- Review database migrations and access policies before applying them.
- Escape untrusted data before inserting it into HTML.

This project includes adapted material credited in `LICENSE`. Derivative distributions must follow CC BY-NC-SA 4.0.
