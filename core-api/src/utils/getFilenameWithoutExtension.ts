export default function getFilenameWithoutExtension(filename: string): string {
    return filename.replace(/\.[^/.]+$/, '');
}
