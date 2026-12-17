const express = require('express');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const ffmpegStatic = require('ffmpeg-static');

const app = express();
const PORT = process.env.PORT || 7860;

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Create downloads folder if not exists
const downloadsDir = path.join(__dirname, 'downloads');
if (!fs.existsSync(downloadsDir)) {
    fs.mkdirSync(downloadsDir, { recursive: true });
}

// API endpoint to download video
app.post('/api/download', (req, res) => {
    const { url, format, subtitles } = req.body;

    if (!url) {
        return res.status(400).json({ error: 'URL is required' });
    }

    console.log(`[Mego] Starting download for: ${url} [Format: ${format}]`);

    const outputTemplate = path.join(downloadsDir, '%(title)s.%(ext)s');

    // Fallback to system yt-dlp if running in Docker, otherwise local executable
    const ytDlpPath = fs.existsSync(path.join(__dirname, 'yt-dlp.exe'))
        ? path.join(__dirname, 'yt-dlp.exe')
        : 'yt-dlp';

    let args = [url, '-o', outputTemplate, '--no-playlist', '--ffmpeg-location', ffmpegStatic];

    if (format === 'audio') {
        args.push('-x', '--audio-format', 'mp3');
    } else if (format === '1080p') {
        args.push('-f', 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080]');
    } else if (format === '720p') {
        args.push('-f', 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720]');
    } else {
        args.push('-f', 'bv*+ba/b');
    }

    if (subtitles === 'embed') {
        args.push('--write-subs', '--embed-subs');
    } else if (subtitles === 'srt') {
        args.push('--write-subs', '--sub-langs', 'all');
    }

    const ytDlp = spawn(ytDlpPath, args);

    let logs = '';
    ytDlp.stdout.on('data', (data) => {
        logs += data.toString();
        console.log(`[yt-dlp]: ${data.toString().trim()}`);
    });

    ytDlp.stderr.on('data', (data) => {
        console.error(`[yt-dlp err]: ${data.toString().trim()}`);
    });

    ytDlp.on('close', (code) => {
        if (code === 0) {
            res.json({ success: true, message: 'Download completed successfully! Saved to downloads folder.' });
        } else {
            res.status(500).json({ success: false, error: 'Download failed. Check server console for details.' });
        }
    });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n✨ Mego downloader backend running at http://localhost:${PORT}\n`);
});
