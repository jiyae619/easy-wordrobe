import { Component, type ReactNode } from 'react';

/** Keeps one broken screen (bad record, failed page download) from blanking the whole app. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
    state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    componentDidCatch(error: unknown) {
        console.error('Screen crashed:', error);
    }

    render() {
        if (!this.state.failed) return this.props.children;
        return (
            <div role="alert" className="text-center py-16 px-6">
                <h2 className="font-display text-xl font-extrabold text-ink">This screen didn't load</h2>
                <p className="text-sm text-ink/70 mt-2 mb-5">Your closet is safe. Reload to try again.</p>
                <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="h-11 px-5 rounded-full bg-ink text-paper text-sm font-bold active:scale-[0.97]"
                >
                    Reload
                </button>
            </div>
        );
    }
}
