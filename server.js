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

// Create downloads folder if not exists (for potential temp use)
const downloadsDir = path.join(__dirname, 'downloads');
if (!fs.existsSync(downloadsDir)) {
    fs.mkdirSync(downloadsDir, { recursive: true });
}

// API endpoint to download video - streams directly to browser
app.post('/api/download', (req, res) => {
    const { url, format, subtitles } = req.body;

    if (!url) {
        return res.status(400).json({ error: 'URL is required' });
    }

    console.log(`[Mego] Starting download for: ${url} [Format: ${format}]`);

    // Fallback to system yt-dlp if running in Docker, otherwise local executable
    const ytDlpPath = fs.existsSync(path.join(__dirname, 'yt-dlp.exe'))
        ? path.join(__dirname, 'yt-dlp.exe')
        : 'yt-dlp';

    let args = [url, '-o', '-', '--no-playlist', '--ffmpeg-location', ffmpegStatic];

    // Determine file extension and content type based on format
    let fileExt = 'mp4';
    let contentType = 'video/mp4';

    if (format === 'audio') {
        args.push('-x', '--audio-format', 'mp3');
        fileExt = 'mp3';
        contentType = 'audio/mpeg';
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

    let errorOutput = '';
    let headersSent = false;
    let fileName = 'video';

    // Capture stderr for error handling and filename extraction
    ytDlp.stderr.on('data', (data) => {
        const output = data.toString();
        errorOutput += output;
        console.error(`[yt-dlp err]: ${output.trim()}`);

        // Try to extract filename from yt-dlp output
        const destMatch = output.match(/\[download\] Destination: (.+)/);
        if (destMatch && !headersSent) {
            fileName = path.basename(destMatch[1]);
        }
        const mergeMatch = output.match(/Merging formats into "(.+)"/);
        if (mergeMatch && !headersSent) {
            fileName = path.basename(mergeMatch[1]);
        }
    });

    // Stream stdout directly to response
    ytDlp.stdout.on('data', (data) => {
        if (!headersSent) {
            // Set headers on first chunk
            res.setHeader('Content-Type', contentType);
            res.setHeader('Content-Disposition', `attachment; filename="${fileName}.${fileExt}"`);
            res.setHeader('Transfer-Encoding', 'chunked');
            headersSent = true;
        }
        res.write(data);
    });

    ytDlp.on('close', (code) => {
        if (code === 0) {
            if (!headersSent) {
                // Edge case: no data received but process succeeded
                res.status(500).json({ success: false, error: 'No data received from yt-dlp' });
            } else {
                res.end();
                console.log(`[Mego] Download streamed successfully: ${fileName}.${fileExt}`);
            }
        } else {
            const errorMsg = errorOutput || 'Download failed';
            console.error(`[Mego] Download failed with code ${code}: ${errorMsg}`);
            if (!headersSent) {
                res.status(500).json({ success: false, error: errorMsg });
            } else {
                res.end();
            }
        }
    });

    ytDlp.on('error', (err) => {
        console.error(`[Mego] Spawn error: ${err.message}`);
        if (!headersSent) {
            res.status(500).json({ success: false, error: `Failed to start download: ${err.message}` });
        } else {
            res.end();
        }
    });

    // Handle client disconnect
    req.on('close', () => {
        if (!req.writableEnded) {
            ytDlp.kill('SIGTERM');
            console.log('[Mego] Client disconnected, killed yt-dlp process');
        }
    });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n✨ Mego downloader backend running at http://localhost:${PORT}\n`);
});