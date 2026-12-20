import { defineConfig } from 'drizzle-kit';

// `npm run db:generate` turns changes in server/db/schema.ts into a new SQL migration in drizzle/.
export default defineConfig({
  dialect: 'postgresql',
  schema: './server/db/schema.ts',
  out: './drizzle',
});
