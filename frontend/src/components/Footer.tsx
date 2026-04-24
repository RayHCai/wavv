import Link from 'next/link';

export function Footer() {
    return (
        <footer className="py-10 border-t border-gray-200 bg-gray-0">
            <div className="max-w-6xl mx-auto px-6">
                <div className="flex flex-col md:flex-row justify-between items-center gap-6">
                    {/* Logo */}
                    <div className="flex items-center gap-2">
                        <div className="w-6 h-6 rounded-md flex items-center justify-center bg-primary">
                            <span className="text-white italic text-sm">w</span>
                        </div>
                        <span className="font-medium text-gray-900">wavv</span>
                    </div>

                    {/* Links */}
                    <nav className="flex gap-6" aria-label="Footer navigation">
                        <Link
                            href="/privacy"
                            className="text-sm text-gray-500 hover:text-gray-900 transition-colors underline-offset-4 hover:underline cursor-pointer"
                        >
                            Privacy Policy
                        </Link>
                        <Link
                            href="/terms"
                            className="text-sm text-gray-500 hover:text-gray-900 transition-colors underline-offset-4 hover:underline cursor-pointer"
                        >
                            Terms of Service
                        </Link>
                    </nav>

                    {/* Copyright */}
                    <p className="text-sm text-gray-400">
                        &copy; 2026 Wavv AI LLC.
                    </p>
                </div>
            </div>
        </footer>
    );
}
