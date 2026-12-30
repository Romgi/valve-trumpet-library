// Vercel Authentication protects the project, including its production alias.
// This additional opt-in keeps unconfigured copies and previews closed.
export async function libraryAccess() {
  return process.env.VALVE_PRIVATE_PROJECT === 'enabled' &&
    (!process.env.VERCEL_ENV || process.env.VERCEL_ENV === 'production')
}
