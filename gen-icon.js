// 生成一个 32x32 的简单 ICO 图标（深蓝底 + 白色终端提示符图案）
const fs = require('fs');
const path = require('path');

const W = 32, H = 32;
const pixels = Buffer.alloc(W * H * 4); // BGRA

function setPx(x, y, b, g, r, a = 255) {
  const i = (y * W + x) * 4;
  pixels[i] = b; pixels[i + 1] = g; pixels[i + 2] = r; pixels[i + 3] = a;
}

// 背景：深蓝渐变圆角方块
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const corner = (x < 4 && y < 4) || (x >= W - 4 && y < 4) || (x < 4 && y >= H - 4) || (x >= W - 4 && y >= H - 4);
    if (corner) { setPx(x, y, 0, 0, 0, 0); continue; }
    const t = y / H;
    setPx(x, y, Math.round(40 + 30 * t), Math.round(80 + 40 * t), Math.round(180 + 40 * t), 255);
  }
}

// 白色 ">" 提示符
const gt = [
  [8, 9], [9, 10], [10, 11], [11, 12], [12, 13], [13, 14], [14, 15],
  [14, 16], [13, 17], [12, 18], [11, 19], [10, 20], [9, 21], [8, 22],
];
for (const [x, y] of gt) {
  setPx(x, y, 255, 255, 255); setPx(x + 1, y, 230, 230, 230);
}
// 下划线光标
for (let x = 17; x <= 24; x++) setPx(x, 22, 120, 220, 255);

// BMP 数据（BITMAPINFOHEADER + 像素，自底向上）
const bmpHeader = Buffer.alloc(40);
bmpHeader.writeUInt32LE(40, 0);        // header size
bmpHeader.writeInt32LE(W, 4);          // width
bmpHeader.writeInt32LE(H * 2, 8);      // height (x2 for AND mask)
bmpHeader.writeUInt16LE(1, 12);        // planes
bmpHeader.writeUInt16LE(32, 14);       // bpp
const andMask = Buffer.alloc(W * H / 8 + 8); // 简化 AND 掩码

const bmpData = Buffer.concat([bmpHeader, pixels, andMask]);

// ICO 文件
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0);         // reserved
icoHeader.writeUInt16LE(1, 2);         // type: icon
icoHeader.writeUInt16LE(1, 4);         // count

const dirEntry = Buffer.alloc(16);
dirEntry.writeUInt8(W, 0);             // width
dirEntry.writeUInt8(H, 1);             // height
dirEntry.writeUInt8(0, 2);             // color count
dirEntry.writeUInt8(0, 3);             // reserved
dirEntry.writeUInt16LE(1, 4);          // planes
dirEntry.writeUInt16LE(32, 6);         // bpp
dirEntry.writeUInt32LE(bmpData.length, 8);  // image size
dirEntry.writeUInt32LE(22, 12);        // offset (6 + 16)

const ico = Buffer.concat([icoHeader, dirEntry, bmpData]);
const out = path.join(__dirname, 'src-tauri', 'icons', 'icon.ico');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, ico);
console.log('icon written:', out, ico.length, 'bytes');