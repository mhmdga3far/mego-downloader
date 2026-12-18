const express = require('express');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const ffmpegStatic = require('ffmpeg-static');

const app = express();
const PORT = process.env.PORT || 7860;

// Determine ffmpeg path: Docker uses system ffmpeg, local uses ffmpeg-static
const ffmpegPath = fs.existsSync('/usr/bin/ffmpeg') ? '/usr/bin/ffmpeg' : ffmpegStatic;

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Create downloads folder if not exists (for temp files)
const downloadsDir = path.join(__dirname, 'downloads');
if (!fs.existsSync(downloadsDir)) {
    fs.mkdirSync(downloadsDir, { recursive: true });
}

// API endpoint to download video - saves to temp file, sends to browser, then deletes
app.post('/api/download', (req, res) => {
    const { url, format, subtitles } = req.body;

    if (!url) {
        return res.status(400).json({ error: 'URL is required' });
    }

    console.log(`[Mego] Starting download for: ${url} [Format: ${format}]`);
    console.log(`[Mego] Using ffmpeg at: ${ffmpegPath}`);

    // Fallback to system yt-dlp if running in Docker, otherwise local executable
    const ytDlpPath = fs.existsSync(path.join(__dirname, 'yt-dlp.exe'))
        ? path.join(__dirname, 'yt-dlp.exe')
        : 'yt-dlp';

    // Generate unique temp filename
    const tempId = Date.now() + '-' + Math.random().toString(36).substr(2, 9);
    let fileExt = 'mp4';

    if (format === 'audio') {
        fileExt = 'mp3';
    }

    const tempFilePath = path.join(downloadsDir, `mego-${tempId}.${fileExt}`);

    let args = [url, '-o', tempFilePath, '--no-playlist', '--ffmpeg-location', ffmpegPath];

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

    let errorOutput = '';
    let finalFileName = `video.${fileExt}`;
    let downloadCompleted = false; // Track if yt-dlp finished successfully

    // Capture stderr for error handling and filename extraction
    ytDlp.stderr.on('data', (data) => {
        const output = data.toString();
        errorOutput += output;
        console.error(`[yt-dlp err]: ${output.trim()}`);

        // Try to extract filename from yt-dlp output
        const destMatch = output.match(/\[download\] Destination: (.+)/);
        if (destMatch) {
            finalFileName = path.basename(destMatch[1]);
        }
        const mergeMatch = output.match(/Merging formats into "(.+)"/);
        if (mergeMatch) {
            finalFileName = path.basename(mergeMatch[1]);
        }
    });

    ytDlp.on('close', (code) => {
        downloadCompleted = true;
        if (code === 0) {
            // Check if file exists and has content
            if (fs.existsSync(tempFilePath)) {
                const stats = fs.statSync(tempFilePath);
                if (stats.size > 0) {
                    console.log(`[Mego] Download complete: ${finalFileName} (${stats.size} bytes)`);

                    // Send file to browser using res.download
                    res.download(tempFilePath, finalFileName, (err) => {
                        if (err) {
                            console.error(`[Mego] Error sending file: ${err.message}`);
                            if (!res.headersSent) {
                                res.status(500).json({ success: false, error: 'Failed to send file' });
                            }
                        } else {
                            console.log(`[Mego] File sent successfully: ${finalFileName}`);
                        }

                        // Delete temp file after sending (or on error)
                        fs.unlink(tempFilePath, (unlinkErr) => {
                            if (unlinkErr) {
                                console.error(`[Mego] Failed to delete temp file: ${unlinkErr.message}`);
                            } else {
                                console.log(`[Mego] Temp file deleted: ${tempFilePath}`);
                            }
                        });
                    });
                } else {
                    console.error('[Mego] Downloaded file is empty');
                    fs.unlink(tempFilePath, () => {});
                    res.status(500).json({ success: false, error: 'Downloaded file is empty' });
                }
            } else {
                console.error('[Mego] Temp file not found after download');
                res.status(500).json({ success: false, error: 'Download failed - file not created' });
            }
        } else {
            // Extract meaningful error from yt-dlp output
            let errorMsg = errorOutput || 'Download failed';

            // Clean up error message - get the last meaningful line
            const errorLines = errorOutput.split('\n').filter(line => line.trim());
            const lastError = errorLines[errorLines.length - 1]?.trim();
            if (lastError) {
                errorMsg = lastError;
            }

            console.error(`[Mego] Download failed with code ${code}: ${errorMsg}`);
            // Clean up temp file if it exists
            if (fs.existsSync(tempFilePath)) {
                fs.unlink(tempFilePath, () => {});
            }
            res.status(500).json({ success: false, error: errorMsg });
        }
    });

    ytDlp.on('error', (err) => {
        console.error(`[Mego] Spawn error: ${err.message}`);
        // Clean up temp file if it exists
        if (fs.existsSync(tempFilePath)) {
            fs.unlink(tempFilePath, () => {});
        }
        if (!res.headersSent) {
            res.status(500).json({ success: false, error: `Failed to start download: ${err.message}` });
        }
    });

    // Handle client disconnect - only kill yt-dlp if download hasn't completed
    req.on('close', () => {
        if (!downloadCompleted) {
            // Download still in progress - kill yt-dlp and clean up
            ytDlp.kill('SIGTERM');
            if (fs.existsSync(tempFilePath)) {
                fs.unlink(tempFilePath, () => {});
            }
            console.log('[Mego] Client disconnected during download, killed yt-dlp and cleaned up temp file');
        } else if (downloadCompleted && !res.headersSent) {
            // Download completed but client disconnected before file could be sent
            // Clean up temp file since it won't be sent
            if (fs.existsSync(tempFilePath)) {
                fs.unlink(tempFilePath, () => {});
            }
            console.log('[Mego] Client disconnected after download completed, cleaned up temp file');
        }
        // If downloadCompleted and headersSent, file is being sent - let res.download handle cleanup
    });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n✨ Mego downloader backend running at http://localhost:${PORT}\n`);
});