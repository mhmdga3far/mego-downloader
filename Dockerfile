FROM node:20-slim

# Install Python and dependencies required for yt-dlp & ffmpeg
RUN apt-get update && apt-get install -y \
    python3 \
    python3-pip \
    ffmpeg \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Install latest yt-dlp globally
RUN curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp

# Create app directory
WORKDIR /app

# Install app dependencies
COPY package*.json ./
RUN npm install --production

# Copy app source code and public assets
COPY . .

# Remove local Windows binary if present so Docker uses system yt-dlp
RUN rm -f yt-dlp.exe

# Expose port (Hugging Face Spaces requires 7860)
EXPOSE 7860

# Start server
CMD ["npm", "start"]
