#!/bin/bash
# Makes the bot's WhatsApp stickers (512x512 webp, round, our own photos) and the welcome voice note.
set -e
cd "$(dirname "$0")"
F=/System/Library/Fonts/Supplemental/Impact.ttf
sticker() { # in out line1 line2
  ffmpeg -y -loglevel error -i "public/img/$1" -vf "
    scale=512:512:force_original_aspect_ratio=increase,crop=512:512,format=rgba,
    drawtext=fontfile=$F:text='$3':fontsize=58:fontcolor=white:borderw=5:bordercolor=black:x=(w-tw)/2:y=70,
    drawtext=fontfile=$F:text='$4':fontsize=58:fontcolor=#FFD54A:borderw=5:bordercolor=black:x=(w-tw)/2:y=h-th-80,
    geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(hypot(X-256,Y-256),246),255,if(lt(hypot(X-256,Y-256),256),255,0))',
    drawbox=x=0:y=0:w=0:h=0" -c:v libwebp -lossless 0 -q:v 80 "public/img/sticker/$2"
}
sticker trail/raft-1.jpg   hold.webp    "SEATS"        "PAKDI!"
sticker trail/raft-4.jpg   confirm.webp "SEE YOU ON"   "THE RIVER"
sticker hero.jpg           quiz.webp    "ADVENTURE"    "UNLOCKED"
# Welcome voice note (macOS voice "Lekha", Hindi). WhatsApp voice notes are ogg/opus.
say -v Lekha -o /tmp/rd-welcome.aiff "नमस्ते! गंगा रैपिड्स एडवेंचर्स में आपका स्वागत है। राफ्टिंग करनी है या बंजी जंप? बस मैसेज कीजिए, प्राइस, स्लॉट्स और टाइमिंग, सब मैं यहीं बता दूँगी। और हाँ, लाइफ जैकेट हम देंगे, हिम्मत आप लाना!"
ffmpeg -y -loglevel error -i /tmp/rd-welcome.aiff -ac 1 -ar 48000 -c:a libopus -b:a 32k public/audio/welcome.ogg
