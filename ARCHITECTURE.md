# BW2-Pixel — Technical Architecture & AI Coding Rules

## 1. Tech Stack
- **Ngôn ngữ & Render:** Vanilla JavaScript (ES6 Modules) + HTML5 2D Canvas.
- **Âm thanh:** Web Audio API (8-bit procedural SFX).
- **Lưu trữ & Deploy:** LocalStorage (save game), GitHub Pages (PWA).
- **Mục tiêu hiệu năng:** Ổn định 60 FPS trên trình duyệt di động (iOS Safari / Chrome).

## 2. Cấu trúc thư mục chuẩn
```text
bw2-pixel/
├── index.html
├── GDD.md                  # Luật thiết kế game (bắt buộc đọc trước khi code)
├── ARCHITECTURE.md         # Quy chuẩn kỹ thuật (file này)
├── assets/                 # Sprite sheets (Sói, dân, công trình, hiệu ứng)
└── src/
    ├── main.js             # Khởi tạo Canvas, nạp tài nguyên, chạy GameLoop
    ├── core/
    │   ├── gameState.js    # Single Source of Truth (trạng thái toàn game)
    │   ├── eventBus.js     # Giao tiếp giữa các module (tránh gọi chéo)
    │   └── input.js        # Chuẩn hóa sự kiện Chuột (PC) & Cảm ứng (Mobile)
    ├── systems/
    │   ├── world.js        # Bản đồ, tài nguyên, Influence Ring, chu kỳ mùa
    │   ├── godHand.js      # State machine: Idle, Grab, Throw, Pet, Slap, DrawMiracle
    │   ├── beliefSystem.js # Tính Mana, bán kính Influence Ring, thanh Thiện/Ác
    │   └── miracleSystem.js# Nhận diện nét vẽ (\$1 Recognizer) & thực thi phép
    ├── entities/
    │   ├── villagerAI.js   # Utility AI: chấm điểm nhu cầu (Ăn, Xây, Cầu nguyện, Chạy)
    │   └── creatureAI.js   # Sói Trắng: bảng trọng số hành vi, học từ Thưởng/Phạt
    └── ui/
        └── hud.js          # UI tối giản (Mana, thanh Thiện/Ác, thông báo ngắn)