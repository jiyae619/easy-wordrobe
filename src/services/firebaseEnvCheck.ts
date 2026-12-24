/** Shared list for env validation (no Firebase imports — safe to load before Firebase init). */
export const REQUIRED_FIREBASE_ENV_VARS = [
    'VITE_FIREBASE_API_KEY',
    'VITE_FIREBASE_AUTH_DOMAIN',
    'VITE_FIREBASE_PROJECT_ID',
    'VITE_FIREBASE_STORAGE_BUCKET',
    'VITE_FIREBASE_MESSAGING_SENDER_ID',
    'VITE_FIREBASE_APP_ID',
] as const;

export function getFirebaseEnvMissingKeys(): string[] {
    // Name each variable. `import.meta.env[key]` makes Vite copy the whole env,
    // including any stray secret, into the public bundle.
    const values: Record<(typeof REQUIRED_FIREBASE_ENV_VARS)[number], string | undefined> = {
        VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY,
        VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
        VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID,
        VITE_FIREBASE_STORAGE_BUCKET: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
        VITE_FIREBASE_MESSAGING_SENDER_ID: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
        VITE_FIREBASE_APP_ID: import.meta.env.VITE_FIREBASE_APP_ID,
    };
    return REQUIRED_FIREBASE_ENV_VARS.filter((key) => !values[key]);
}
