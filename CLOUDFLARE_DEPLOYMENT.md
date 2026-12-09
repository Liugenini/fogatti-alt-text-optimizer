# Cloudflare deployment

The project keeps the existing Node.js development build and adds a separate
Cloudflare Workers production build.

## Before deployment

1. Rotate the Shopify client secret and DeepSeek API key that appeared in screenshots.
2. Log in with `npx wrangler login`.
3. Create the D1 database:

   ```powershell
   npx wrangler d1 create fogatti-alt-text-optimizer
   ```

4. Replace the placeholder `database_id` in `wrangler.jsonc` with the returned ID.
5. Confirm `SHOPIFY_APP_URL` matches the deployed workers.dev address.

## Secrets

Set each value interactively. Do not paste secret values into source files.

```powershell
npx wrangler secret put SHOPIFY_API_KEY
npx wrangler secret put SHOPIFY_API_SECRET
npx wrangler secret put DEEPSEEK_API_KEY
```

## Database and deployment

```powershell
npm run cf:migrate:remote
npm run deploy:cloudflare
```

After the Worker is reachable, update the Shopify app URL and redirect URLs to
the workers.dev HTTPS address. Keep `ALT_TEXT_PUBLISH_STORE` pointed at the
development test store until the complete workflow has been verified.
