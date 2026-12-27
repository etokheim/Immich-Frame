#!/bin/sh
# Regenerates the committed live photo clips in clips/ from the fixture photos (needs ffmpeg with libx264 and libx265).
# landscape.mp4 and portrait.mp4 are like Immich's encoded videos (H.264 + AAC, short side 720, faststart);
# original.mov is like an iPhone's upload (HEVC in QuickTime), which Immich serves until it has converted a clip.
set -eu
cd "$(dirname "$0")"
photos=../../design/sketches/assets/photos
clip() { # photo, size, output, encoder options
  photo=$1 size=$2 out=$3; shift 3
  # a slow push in, so that a playing clip is visibly different from its still
  ffmpeg -v error -y -loop 1 -framerate 30 -t 2.5 -i "$photos/$photo" -f lavfi -t 2.5 -i sine=frequency=330:sample_rate=44100 \
    -vf "scale=$(echo "$size" | sed 's/x/*2:/')*2,zoompan=z='1+on/750':d=1:x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':fps=30:s=$size,format=yuv420p" \
    "$@" -c:a aac -b:a 32k -shortest -map_metadata -1 "clips/$out"
}
clip 07-family-syttande-mai.jpg 960x720 landscape.mp4 -c:v libx264 -preset slow -crf 32 -movflags +faststart
clip 06-family-fishing.jpg 720x960 portrait.mp4 -c:v libx264 -preset slow -crf 32 -movflags +faststart
clip 07-family-syttande-mai.jpg 960x720 original.mov -c:v libx265 -preset slow -crf 38 -x265-params log-level=error -tag:v hvc1
