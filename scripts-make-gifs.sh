#!/bin/bash
# Makes the bot's short GIF-style loops (mp4, no sound) from our own trip photos.
set -e
cd "$(dirname "$0")"
F=/System/Library/Fonts/Supplemental/Impact.ttf
make() { # in out top bottom
  ffmpeg -y -loglevel error -loop 1 -i "public/img/$1" -t 3 -filter_complex "
    [0]scale=1440:1080:force_original_aspect_ratio=increase,crop=1440:1080,zoompan=z='1+0.0016*on':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=480x360:fps=15,
    drawtext=fontfile=$F:text='$3':fontsize=40:fontcolor=white:borderw=3:bordercolor=black:x=(w-tw)/2:y=18,
    drawtext=fontfile=$F:text='$4':fontsize=44:fontcolor=white:borderw=3:bordercolor=black:x=(w-tw)/2:y=h-th-22+if(lt(t\,0.9)\,200\,if(lt(t\,1.2)\,(1.2-t)*-60\,0)):enable='gte(t,0.9)',
    format=yuv420p" -c:v libx264 -profile:v baseline -movflags +faststart -an "public/img/gif/$2"
}
make hero.jpg          welcome.mp4  "WEEKEND PLAN?"        "GANGA BULA RAHI HAI"
make trail/raft-1.jpg  hold.mp4     "SEATS PAKDI!"         "BAS CONFIRM BAAKI"
make trail/bungee-2.jpg hold-bungee.mp4 "JUMP SPOT RESERVED" "DIL THAAM KE BAITHO"
make trail/raft-4.jpg  confirm.mp4  "SEE YOU ON THE RIVER" "LIFE JACKET READY HAI"
make trail/raft-3.jpg  full.mp4     "YE SLOT HOUSEFULL"    "PAR OPTIONS HAIN"
