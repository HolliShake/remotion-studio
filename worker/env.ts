// Loads .env before any module that reads environment variables.
// Node's process.loadEnvFile() never overrides variables that are already set.
try {
  process.loadEnvFile();
} catch {
  // No .env file present; environment variables only.
}
