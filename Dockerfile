FROM node:20-alpine
# ffmpeg: the admin converts uploaded show episodes to MP3
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
EXPOSE 8080
ENV PORT=8080
ENV AZURACAST_HOST=192.168.0.53
ENV STATION_SHORTCODE=iadt_radio
CMD ["node", "server.js"]
