/**
 * Test environment. Integration tests use a separate database (TEST_DATABASE_URL) that is
 * migrated and truncated by tests/helpers/db.ts — never point this at production.
 */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://janmayen:devpassword@localhost:5432/janmayen_erp_test";
process.env.APP_ENCRYPTION_KEY = process.env.APP_ENCRYPTION_KEY_TEST ?? "test-only-key-test-only-key-test-only-key-0123456789";
process.env.APP_URL = "https://erp.example.test";
process.env.BUSINESS_TIMEZONE = "Asia/Kuala_Lumpur";
process.env.LOG_LEVEL = "error";
for (const k of ["SHOPIFY_SHOP_DOMAIN", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET", "SHOPIFY_ADMIN_ACCESS_TOKEN", "BUFFER_API_KEY", "ANTHROPIC_API_KEY", "SMTP_HOST"]) delete process.env[k];

if (!/_test\b|test/.test(new URL(process.env.DATABASE_URL).pathname)) {
  throw new Error("Refusing to run tests against a database whose name does not contain 'test'");
}
