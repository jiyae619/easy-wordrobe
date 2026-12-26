import React, { useState } from 'react';
import { auth } from '../../services/firebaseConfig';
import { deleteAccount, needsPassword } from '../../services/accountDeletion';

const DeleteAccount: React.FC = () => {
    const [confirming, setConfirming] = useState(false);
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const user = auth.currentUser;
    if (!user) return null;
    const withPassword = needsPassword(user);

    const handleDelete = async () => {
        setBusy(true);
        setError(null);
        const result = await deleteAccount(user, password);
        if (!result.ok) {
            setError(result.message);
            setBusy(false);
            return;
        }
        if (!result.localCleared) {
            alert('Your account was deleted, but some cached data is still on this device. Close other Stylemax tabs, then clear this site’s data in your browser.');
        }
        window.location.reload();
    };

    if (!confirming) {
        return (
            <button type="button" onClick={() => setConfirming(true)} className="h-10 text-sm font-semibold text-red-700">
                Delete my account
            </button>
        );
    }

    return (
        <form
            className="space-y-3 rounded-2xl border border-red-300 p-4"
            onSubmit={(e) => { e.preventDefault(); void handleDelete(); }}
        >
            <p className="text-sm text-ink">
                This permanently deletes your photos, closet, outfit log and account. It can’t be undone.
                {!withPassword && ' Google will ask you to sign in again first.'}
            </p>
            {withPassword && (
                <label className="block text-sm font-semibold text-ink">
                    Your password
                    <input
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="mt-1 w-full px-4 py-3 bg-paper border border-ink/15 rounded-xl text-ink font-medium focus:outline-none focus:ring-2 focus:ring-lime"
                    />
                </label>
            )}
            {error && <p role="alert" className="h-10 text-sm font-semibold text-red-700">{error}</p>}
            <button
                type="submit"
                disabled={busy || (withPassword && !password)}
                className="w-full py-3 rounded-full bg-red-700 text-white text-sm font-bold disabled:opacity-60"
            >
                {busy ? 'Deleting…' : 'Delete everything'}
            </button>
            <button type="button" disabled={busy} onClick={() => { setConfirming(false); setError(null); setPassword(''); }} className="w-full h-10 text-sm font-semibold text-ink">
                Cancel
            </button>
        </form>
    );
};

export default DeleteAccount;
