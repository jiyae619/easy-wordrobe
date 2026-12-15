import { defineConfig } from 'vitest/config';

// Look feedback report (npm run feedback:report). Reads real users' events, so it is kept apart from
// the unit tests and writes only to scripts/feedback/out/ (gitignored).
export default defineConfig({
    test: {
        include: ['scripts/feedback/report.run.ts'],
        testTimeout: 10 * 60 * 1000,
        env: {
            VITE_FIREBASE_API_KEY: 'report',
            VITE_FIREBASE_AUTH_DOMAIN: 'report.firebaseapp.com',
            VITE_FIREBASE_PROJECT_ID: 'report',
            VITE_FIREBASE_STORAGE_BUCKET: 'report.firebasestorage.app',
            VITE_FIREBASE_MESSAGING_SENDER_ID: '0',
            VITE_FIREBASE_APP_ID: 'report',
        },
    },
});
