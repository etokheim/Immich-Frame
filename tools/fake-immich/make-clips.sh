#!/bin/sh
# Regenerates the committed live photo clips in clips/ from the fixture photos (needs ffmpeg with libx265).
# They imitate what an iPhone uploads: 1440x1080 HEVC (hvc1) in QuickTime, AAC audio, moov atom at the end,
# location and creation time in the metadata; the portrait one is stored sideways with a rotation matrix.
set -eu
cd "$(dirname "$0")"
photos=../../design/sketches/assets/photos
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
clip() { # photo, filter that ends in a 1440x1080 picture, rotation, output
  ffmpeg -v error -y -loop 1 -framerate 30 -t 2.5 -i "$photos/$1" -f lavfi -t 2.5 -i sine=frequency=330:sample_rate=44100 \
    -vf "$2,format=yuv420p" -c:v libx265 -preset slow -crf 38 -x265-params log-level=error -tag:v hvc1 \
    -c:a aac -b:a 32k -shortest "$tmp/clip.mov"
  ffmpeg -v error -y -display_rotation "$3" -i "$tmp/clip.mov" -map 0 -c copy -tag:v hvc1 -movflags use_metadata_tags \
    -metadata com.apple.quicktime.make=Apple -metadata com.apple.quicktime.location.ISO6709=+59.9100+010.7500+000.000/ \
    -metadata creation_time=2026-12-14T08:00:00Z "clips/$4"
}
# a slow push in, so that a playing clip is visibly different from its still
push="zoompan=z='1+on/750':d=1:x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':fps=30"
clip 07-family-syttande-mai.jpg "scale=2880:2160,$push:s=1440x1080" 0 landscape.mov
clip 06-family-fishing.jpg "scale=2160:2880,$push:s=1080x1440,transpose=cclock" -90 portrait.mov
