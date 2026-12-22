/**
 * Formatting, timestamp parsing, and safe filename helpers (no control-regex rules).
 */

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
	const k = 1024;
	const sizes = ['B', 'KB', 'MB', 'GB'];
	const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
	return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 1)} ${sizes[i]}`;
}

export function formatTimestamp(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
	const totalTenths = Math.round(seconds * 10);
	const tenths = totalTenths % 10;
	const totalSeconds = Math.floor(totalTenths / 10);
	const secs = totalSeconds % 60;
	const totalMinutes = Math.floor(totalSeconds / 60);
	const mins = totalMinutes % 60;
	const hours = Math.floor(totalMinutes / 60);

	const ss = String(secs).padStart(2, '0');
	const mm = String(mins).padStart(2, '0');

	if (hours > 0) {
		return `${String(hours).padStart(2, '0')}:${mm}:${ss}.${tenths}`;
	}
	return `${mm}:${ss}.${tenths}`;
}

export function parseTimestamp(raw: string): number | null {
	const text = raw.trim();
	if (!text) return null;

	const parts = text.split(':').map((part) => part.trim());
	if (parts.length > 3 || parts.some((part) => part === '' || Number.isNaN(Number(part)))) {
		return null;
	}

	const nums = parts.map(Number);
	if (nums.some((n) => n < 0 || !Number.isFinite(n))) {
		return null;
	}

	if (nums.length === 1) return nums[0];
	if (nums.length === 2) return nums[0] * 60 + nums[1];
	return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

export function formatSecondsForFfmpeg(seconds: number): string {
	return Math.max(0, seconds).toFixed(3);
}

export function getExtension(filename: string): string {
	const dot = filename.lastIndexOf('.');
	if (dot <= 0 || dot === filename.length - 1) return '';
	const ext = filename.slice(dot).toLowerCase();
	return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

export function stripExtension(filename: string): string {
	const dot = filename.lastIndexOf('.');
	if (dot <= 0) return filename;
	return filename.slice(0, dot);
}

export function sanitizeFilename(rawName: string, fallback = 'converted-media'): string {
	let cleaned = '';
	for (const char of rawName) {
		const code = char.charCodeAt(0);
		if (code <= 0x1f || code === 0x7f) continue;

		if (char === '\\' || char === '/') {
			cleaned += '_';
		} else if (!'<>:"|?*'.includes(char)) {
			cleaned += char;
		}
	}

	cleaned = cleaned.trim().slice(0, 160);
	if (!cleaned || cleaned === '.' || cleaned === '..') {
		return fallback;
	}
	return cleaned;
}

export function ensureExtension(name: string, ext: string): string {
	const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
	const safe = sanitizeFilename(name, `output${cleanExt}`);
	return safe.toLowerCase().endsWith(cleanExt.toLowerCase()) ? safe : `${safe}${cleanExt}`;
}

export function detectMediaKind(file: File): 'video' | 'audio' {
	if (file.type.startsWith('audio/')) return 'audio';
	if (file.type.startsWith('video/')) return 'video';

	const ext = getExtension(file.name);
	if (['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus', '.wma'].includes(ext)) {
		return 'audio';
	}
	return 'video';
}

export function formatElapsed(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}
