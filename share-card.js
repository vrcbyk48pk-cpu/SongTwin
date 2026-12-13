/* =========================================================
   SongTwin share card
   Draws a result as a 1080x1920 picture (Instagram story size) on a <canvas>
   and returns it as a PNG file. app.js uses it for the Share button,
   for songs (square album cover) and movies (tall poster).

   About the album cover: a canvas may only be saved as a picture if every image
   on it is allowed to be used by other websites (this is called CORS). So we load
   the cover with crossOrigin = "anonymous". If Apple's server refuses, we try the
   same picture through a free image proxy (images.weserv.nl) that does allow it.
   If that fails too, we draw a coloured placeholder cover instead.
   ========================================================= */
(() => {
  'use strict';

  const W = 1080;
  const H = 1920;
  const C = {
    cobalt: '#2A2AD4', pink: '#FF5FA2', yellow: '#FFE15A',
    cream: '#FFF6E5', ink: '#160F3A', muted: '#D4D6FF', white: '#FFFFFF',
  };
  const HEAD = '"Bricolage Grotesque", system-ui, sans-serif';
  const BODY = '"Inter", system-ui, -apple-system, "Segoe UI", sans-serif';
  const STAR = 'M12 2l2.9 6.3 6.9.7-5.2 4.6 1.5 6.8L12 17l-6.1 3.4 1.5-6.8L2.2 9l6.9-.7z';
  const NOTE = ['M9 18V5l11-2v13', 'M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'];
  const FILM = ['M4 5h16v14H4z', 'M8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4'];

  // ---------- image loading ----------
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image failed: ' + src));
      img.src = src;
    });
  }

  /** True if the image can be drawn without "tainting" the canvas (CORS allowed). */
  function isUsable(img) {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, 1, 1);
      ctx.getImageData(0, 0, 1, 1);
      return true;
    } catch {
      return false;
    }
  }

  /** The image directly, then through the image proxy, then give up (placeholder). */
  async function loadCover(url, w = 720, h = 720) {
    if (!url) return null;
    const proxied = 'https://images.weserv.nl/?url=' +
      encodeURIComponent(url.replace(/^https?:\/\//, '')) + `&w=${w}&h=${h}&fit=cover`;
    for (const src of [url, proxied]) {
      try {
        const img = await loadImage(src);
        if (isUsable(img)) return img;
      } catch { /* try the next one */ }
    }
    return null;
  }

  // ---------- drawing helpers ----------
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /** A "sticker": hard ink shadow below, then the shape with an ink border. */
  function sticker(ctx, x, y, w, h, r, fill, shadow = 14, border = 6) {
    ctx.fillStyle = C.ink;
    roundRect(ctx, x, y + shadow, w, h, r);
    ctx.fill();
    ctx.fillStyle = fill;
    roundRect(ctx, x, y, w, h, r);
    ctx.fill();
    ctx.lineWidth = border;
    ctx.strokeStyle = C.ink;
    ctx.stroke();
  }

  /** Split text into lines that fit maxWidth. Cuts off with "…" after maxLines. */
  function wrap(ctx, text, maxWidth, maxLines) {
    const words = String(text).split(/\s+/);
    const lines = [];
    let line = '';
    for (const word of words) {
      const test = line ? line + ' ' + word : word;
      if (ctx.measureText(test).width <= maxWidth || !line) line = test;
      else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    if (lines.length > maxLines) {
      lines.length = maxLines;
      let last = lines[maxLines - 1];
      while (ctx.measureText(last + '…').width > maxWidth && last.includes(' ')) last = last.replace(/\s+\S*$/, '');
      lines[maxLines - 1] = last + '…';
    }
    return lines;
  }

  /** Biggest font size (down to min) at which the text fits in maxLines lines. */
  function fitText(ctx, text, font, start, min, maxWidth, maxLines) {
    let size = start;
    for (; size > min; size -= 4) {
      ctx.font = font(size);
      const lines = wrap(ctx, text, maxWidth, 99);
      // also check that no single long word sticks out
      if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= maxWidth)) break;
    }
    ctx.font = font(size);
    return { size, lines: wrap(ctx, text, maxWidth, maxLines) };
  }

  /** A coloured stand-in cover (w x h) with an icon and the title. */
  function drawPlaceholder(ctx, item, x, y, w, h) {
    const palettes = [[C.pink, C.yellow], [C.yellow, C.pink], [C.cream, C.pink], [C.yellow, C.cream], [C.pink, C.cream]];
    let hash = 0;
    for (const ch of item.title + (item.subtitle || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const [a, b] = palettes[hash % palettes.length];
    ctx.fillStyle = a;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = b;
    ctx.beginPath();
    ctx.moveTo(x + w * 1.1, y + h * 0.45);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x + w * 0.45, y + h * 1.1);
    ctx.lineTo(x - w * 0.1, y + h * 1.1);
    ctx.lineTo(x + w * 1.1, y - h * 0.1);
    ctx.closePath();
    ctx.fill();
    // music note (songs) or film strip (movies)
    ctx.save();
    ctx.translate(x + 50, y + 50);
    ctx.scale(6, 6);
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const d of item.shape === 'poster' ? FILM : NOTE) ctx.stroke(new Path2D(d));
    ctx.restore();
    // title in the corner
    ctx.fillStyle = C.ink;
    ctx.textAlign = 'left';
    const t = fitText(ctx, item.title, (n) => `800 ${n}px ${HEAD}`, 96, 48, w - 100, 3);
    t.lines.reverse().forEach((line, i) => ctx.fillText(line, x + 50, y + h - 50 - i * t.size * 1.02));
  }

  function appAddress() {
    const path = location.pathname.replace(/index\.html$/, '').replace(/\/$/, '');
    return location.host + path;
  }

  // ---------- the card ----------
  /**
   * draw(item, label, address)
   *   item: { title, subtitle, tags, why, imageUrl, shape: 'square' | 'poster', whyTitle, footer }
   */
  async function draw(item, label, address = appAddress()) {
    const poster = item.shape === 'poster';
    // fonts must be loaded, or the canvas uses a plain fallback font
    if (document.fonts) {
      await Promise.all([
        document.fonts.load(`800 80px ${HEAD}`),
        document.fonts.load(`600 40px ${BODY}`),
        document.fonts.load(`400 40px ${BODY}`),
      ]).catch(() => {});
    }
    const cover = poster ? await loadCover(item.imageUrl, 500, 750) : await loadCover(item.imageUrl);

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'alphabetic';

    // background + a few soft decorative circles
    ctx.fillStyle = C.cobalt;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    for (const [cx, cy, r] of [[980, 260, 220], [90, 1500, 260], [1000, 1780, 140]]) {
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    }

    // logo: star + "songtwin"
    ctx.font = `800 64px ${HEAD}`;
    const logoW = ctx.measureText('songtwin').width + 78;
    let x = (W - logoW) / 2;
    ctx.save();
    ctx.translate(x, 92);
    ctx.rotate(-8 * Math.PI / 180);
    ctx.scale(2.7, 2.7);
    ctx.fillStyle = C.yellow; ctx.strokeStyle = C.ink; ctx.lineWidth = 1.6; ctx.lineJoin = 'round';
    const star = new Path2D(STAR);
    ctx.translate(0, 0);
    ctx.fill(star); ctx.stroke(star);
    ctx.restore();
    ctx.fillStyle = C.white;
    ctx.textAlign = 'left';
    ctx.fillText('songtwin', x + 78, 150);

    // pill with the result label
    ctx.font = `800 40px ${HEAD}`;
    const pillText = label || 'My song twin';
    const pw = ctx.measureText(pillText).width + 64;
    ctx.save();
    ctx.translate(W / 2, 250);
    ctx.rotate(2 * Math.PI / 180);
    sticker(ctx, -pw / 2, -38, pw, 76, 38, C.yellow, 6, 4);
    ctx.fillStyle = C.ink;
    ctx.textAlign = 'center';
    ctx.fillText(pillText, 0, 14);
    ctx.restore();

    // album cover (square) or movie poster (2:3), slightly tilted; both 600 tall
    const S = 600;
    const CW = poster ? 400 : S;
    const coverY = 320;
    ctx.save();
    ctx.translate(W / 2, coverY + S / 2);
    ctx.rotate((poster ? -3 : -2) * Math.PI / 180);
    ctx.fillStyle = C.ink;
    roundRect(ctx, -CW / 2, -S / 2 + 18, CW, S, 40);
    ctx.fill();
    ctx.save();
    roundRect(ctx, -CW / 2, -S / 2, CW, S, 40);
    ctx.clip();
    if (cover) ctx.drawImage(cover, -CW / 2, -S / 2, CW, S);
    else drawPlaceholder(ctx, item, -CW / 2, -S / 2, CW, S);
    ctx.restore();
    roundRect(ctx, -CW / 2, -S / 2, CW, S, 40);
    ctx.lineWidth = 8;
    ctx.strokeStyle = C.ink;
    ctx.stroke();
    ctx.restore();

    // title + artist
    ctx.textAlign = 'center';
    ctx.fillStyle = C.white;
    let y = coverY + S + 120;
    const title = fitText(ctx, item.title, (n) => `800 ${n}px ${HEAD}`, 92, 56, 940, 2);
    for (const line of title.lines) { ctx.fillText(line, W / 2, y); y += title.size * 1.05; }
    y += 6;
    ctx.fillStyle = C.muted;
    ctx.font = `600 42px ${BODY}`;
    ctx.fillText(wrap(ctx, item.subtitle || '', 940, 1)[0], W / 2, y);
    y += 50;

    // the 3 tags as chips (white, yellow, pink like on screen)
    const chipColors = [C.white, C.yellow, C.pink];
    ctx.font = `600 32px ${BODY}`;
    const tags = (item.tags || []).slice(0, 3);
    const chipW = tags.map((t) => ctx.measureText(t).width + 52);
    const gap = 16;
    let rows = [[]];
    let rowW = 0;
    tags.forEach((t, i) => {
      if (rowW + chipW[i] > 980 && rows[rows.length - 1].length) { rows.push([]); rowW = 0; }
      rows[rows.length - 1].push(i);
      rowW += chipW[i] + gap;
    });
    for (const row of rows) {
      const total = row.reduce((s, i) => s + chipW[i], 0) + gap * (row.length - 1);
      let cx = (W - total) / 2;
      for (const i of row) {
        ctx.save();
        ctx.translate(cx + chipW[i] / 2, y + 34);
        if (i === 1) ctx.rotate(-1.5 * Math.PI / 180);
        sticker(ctx, -chipW[i] / 2, -32, chipW[i], 64, 32, chipColors[i], 0, 4);
        ctx.fillStyle = C.ink;
        ctx.fillText(tags[i], 0, 11);
        ctx.restore();
        cx += chipW[i] + gap;
      }
      y += 80;
    }
    y += 20;

    // "Why it's you" / "Why tonight" card (movie texts are longer: a bit smaller)
    const whySize = poster ? 32 : 36;
    const whyGap = poster ? 44 : 50;
    ctx.font = `400 ${whySize}px ${BODY}`;
    const whyLines = wrap(ctx, item.why || '', 820, poster ? 6 : 5);
    const cardH = 70 + 50 + whyLines.length * whyGap + 30;
    ctx.save();
    ctx.translate(W / 2, y + cardH / 2);
    ctx.rotate(1 * Math.PI / 180);
    sticker(ctx, -450, -cardH / 2, 900, cardH, 40, C.cream, 12, 5);
    ctx.textAlign = 'left';
    ctx.fillStyle = C.ink;
    ctx.font = `800 44px ${HEAD}`;
    ctx.fillText(item.whyTitle || "Why it's you", -400, -cardH / 2 + 82);
    ctx.font = `400 ${whySize}px ${BODY}`;
    whyLines.forEach((line, i) => ctx.fillText(line, -400, -cardH / 2 + 142 + i * whyGap));
    ctx.restore();

    // footer
    ctx.textAlign = 'center';
    ctx.fillStyle = C.yellow;
    ctx.font = `800 56px ${HEAD}`;
    ctx.fillText(item.footer || 'Find your song twin', W / 2, H - 100);
    ctx.fillStyle = C.muted;
    ctx.font = `500 30px ${BODY}`;
    ctx.fillText(address, W / 2, H - 52);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return { blob, usedCover: Boolean(cover) };
  }

  window.SongTwinCard = { draw };
})();
