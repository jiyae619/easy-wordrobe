import { defineConfig } from 'vitest/config';

// Stylist eval runner (npm run eval:stylist). Kept apart from the unit tests: it can call the live
// model and writes reports. Firebase values are placeholders: the eval never touches Firebase, but
// importing the app's modules checks that they are set.
export default defineConfig({
    test: {
        include: ['scripts/eval/stylist/run.eval.ts'],
        testTimeout: 60 * 60 * 1000,
        env: {
            VITE_FIREBASE_API_KEY: 'eval',
            VITE_FIREBASE_AUTH_DOMAIN: 'eval.firebaseapp.com',
            VITE_FIREBASE_PROJECT_ID: 'eval',
            VITE_FIREBASE_STORAGE_BUCKET: 'eval.firebasestorage.app',
            VITE_FIREBASE_MESSAGING_SENDER_ID: '0',
            VITE_FIREBASE_APP_ID: 'eval',
        },
    },
});
