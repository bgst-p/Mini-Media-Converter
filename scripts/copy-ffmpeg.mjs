import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

const targets = [
    {
        label: 'single-thread (@ffmpeg/core)',
        srcDir: path.join(root, 'node_modules', '@ffmpeg', 'core', 'dist', 'esm'),
        destDir: path.join(root, 'static', 'ffmpeg', 'st'),
        files: ['ffmpeg-core.js', 'ffmpeg-core.wasm']
    },
    {
        label: 'multi-thread (@ffmpeg/core-mt)',
        srcDir: path.join(root, 'node_modules', '@ffmpeg', 'core-mt', 'dist', 'esm'),
        destDir: path.join(root, 'static', 'ffmpeg', 'mt'),
        files: ['ffmpeg-core.js', 'ffmpeg-core.wasm']
    }

];

for (const target of targets) {
    if (!fs.existsSync(target.srcDir)) {
        console.error(`Missing ${target.label} at: ${target.srcDir}`);
        console.error('Run "npm install" first and verify @ffmpeg/core & @ffmpeg/core-mt are installed.');
        process.exit(1);
    }

    fs.mkdirSync(target.destDir, { recursive: true });

    for (const file of target.files) {
        const srcFile = path.join(target.srcDir, file);
        const destFile = path.join(target.destDir, file);

        if (!fs.existsSync(srcFile)) {
            console.error(`Expected file not found: ${srcFile}`);
            process.exit(1);
        }

        fs.copyFileSync(srcFile, destFile);
    }
}

console.log('Copied FFmpeg WASM cores (st & mt) to static/ffmpeg/.');
