# BW2-Pixel — Game Design Document (GDD)

## 1. Bản sắc cốt lõi (Core Identity)
- **Thể loại:** 2D Pixel Art God Game (lấy cảm hứng từ *Black & White 2*).
- **Nền tảng:** Web Browser (HTML5 Canvas / PWA), tối ưu cho cả PC (chuột) và Mobile (cảm ứng).
- **Trải nghiệm cốt lõi:** Người chơi là một vị thần **tác động gián tiếp** lên thế giới thông qua Bàn Tay Thần (God Hand) và Thần Thú (Sói Trắng). Thế giới tự vận hành; hành động của bạn định hình sự phát triển của ngôi làng và bản chất Thiện/Ác của Thần Thú.

## 2. Vòng lặp lõi (Core Gameplay Loop)
1. **Nhu cầu phát sinh (Desire):** Dân làng tự sinh sống và phát sinh nhu cầu (Đói, Cần gỗ/đá xây nhà, Sợ hãi, Muốn cầu nguyện), hiển thị bằng icon nhỏ trên đầu.
2. **Can thiệp gián tiếp (Intervention):** Người chơi dùng **God Hand** thả tài nguyên, ném vật thể, vẽ phép (Miracles) — hoặc để **Thần Thú** tự xử lý dựa trên những gì nó đã học.
3. **Niềm tin & Thiện/Ác (Belief & Alignment):**
   - Đáp ứng nhu cầu (bằng lòng tốt hoặc sự sợ hãi) giúp dân cầu nguyện, sinh ra **Niềm tin (Belief/Mana)**.
   - Mana dùng để tung phép và mở rộng **Vùng ảnh hưởng (Influence Ring)**.
   - Mọi hành động (chữa lành hay ném dân, xoa đầu hay tát Sói) đều dịch chuyển thanh **Thiện/Ác (Alignment)** và thay đổi ngoại hình/hành vi của Sói.

## 3. Ba trụ cột cơ chế (The 3 Pillars)
- **Trụ cột 1 — God Hand (Giao diện duy nhất):**
  - Nhặt, giữ, thả, ném tài nguyên (gỗ, đá, lương thực) và dân làng.
  - Tương tác trực tiếp với Thần Thú: **Xoa đầu (Thưởng)** để khuyến khích hành vi vừa làm; **Tát (Phạt)** để ngăn chặn hành vi vừa làm.
  - Vẽ ký hiệu đơn giản (Unistroke Gesture) để thi triển phép thuật (Mưa, Lửa, Chữa lành, Thức ăn).
- **Trụ cột 2 — Dân làng tự chủ (Villager Utility AI):**
  - Dân không chờ lệnh. Họ tự đánh giá nhu cầu cấp bách nhất để đi kiếm ăn, chặt gỗ, xây nhà, ngủ hoặc chạy trốn.
  - Khi người chơi thả một dân làng vào gần ruộng/rừng/công trình, họ sẽ tự hiểu và làm công việc đó (Disciple).
- **Trụ cột 3 — Thần Thú học hành vi (Creature AI):**
  - Sói Trắng có bộ nhớ trọng số hành vi (giúp dân, ăn trộm, bảo vệ, phá phách).
  - Sói quan sát hành động của người chơi và học qua phản hồi Thưởng/Phạt tức thời.

## 4. NON-GOALS (Cấm tuyệt đối — Chống lệch hướng RPG / Tower Defense)
> **CẢNH BÁO CHO AI:** Tuyệt đối KHÔNG đề xuất hoặc tự ý code các cơ chế sau:
- ❌ **Không làm Tower Defense:** Không có tháp canh tự bắn, không có hệ thống sinh quái theo đợt (Wave 1, Wave 2...), không có đường đi cố định cho quái.
- ❌ **Không làm RPG truyền thống:** Không có hệ thống cày EXP, lên Level cộng chỉ số (ATK/DEF/CRIT), không có bảng trang bị/vũ khí cho Sói.
- ❌ **Không làm RTS điều khiển vi mô:** Không kéo khung chọn nhóm lính rồi click chuột phải chỉ điểm tấn công.
- ❌ **Không làm Shop mua bán:** Không đánh quái rơi vàng để mở giao diện cửa hàng mua nâng cấp chỉ số.
- ❌ **Không làm UI chằng chịt:** Giữ màn hình sạch sẽ, hạn chế tối đa nút bấm kỹ năng; ưu tiên tương tác trực tiếp trên Canvas.