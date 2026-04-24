import { ImageResponse } from 'next/og';

export const runtime = 'edge';

export const alt = 'Wavv - AI-Powered Tax Workspace';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
    return new ImageResponse(
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                background:
                    'linear-gradient(135deg, #0b1120 0%, #1e293b 50%, #334155 100%)',
                fontFamily: 'Inter, system-ui, sans-serif',
            }}
        >
            {/* Logo */}
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    marginBottom: 30,
                }}
            >
                <span
                    style={{
                        fontSize: 72,
                        fontWeight: 700,
                        color: '#f8fafc',
                        letterSpacing: '-0.02em',
                    }}
                >
                    wavv
                </span>
            </div>

            {/* Tagline */}
            <div
                style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 12,
                }}
            >
                <span
                    style={{
                        fontSize: 24,
                        fontWeight: 500,
                        color: '#94a3b8',
                        letterSpacing: '0.05em',
                        textTransform: 'uppercase' as const,
                    }}
                >
                    AI-Powered Tax Workspace
                </span>
                <span
                    style={{
                        fontSize: 17,
                        fontWeight: 400,
                        color: '#64748b',
                        maxWidth: 450,
                        textAlign: 'center' as const,
                    }}
                >
                    Streamline your tax workflow with intelligent automation
                </span>
            </div>

            {/* Bottom accent line */}
            <div
                style={{
                    position: 'absolute',
                    bottom: 0,
                    left: 0,
                    right: 0,
                    height: 3,
                    background:
                        'linear-gradient(90deg, #475569 0%, #94a3b8 50%, #475569 100%)',
                }}
            />
        </div>,
        { ...size },
    );
}
