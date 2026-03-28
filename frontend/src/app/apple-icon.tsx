import { ImageResponse } from 'next/og';

export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

export default function AppleIcon() {
    return new ImageResponse(
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'linear-gradient(135deg, #0b1120 0%, #1e293b 100%)',
                borderRadius: 40,
                fontFamily: 'system-ui, sans-serif',
            }}
        >
            <span
                style={{
                    fontSize: 108,
                    fontWeight: 700,
                    color: '#f8fafc',
                    letterSpacing: '-0.03em',
                }}
            >
                w
            </span>
        </div>,
        { ...size },
    );
}
