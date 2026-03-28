import { ImageResponse } from 'next/og';

export const size = { width: 32, height: 32 };
export const contentType = 'image/png';

export default function Icon() {
    return new ImageResponse(
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: '#0b1120',
                borderRadius: 6,
                fontFamily: 'system-ui, sans-serif',
            }}
        >
            <span
                style={{
                    fontSize: 20,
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
