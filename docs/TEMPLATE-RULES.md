# Luật soạn story-template (Template Authoring Rules)

Bộ luật này sinh ra từ việc xem lại các video render thật từ story-templates. Mỗi luật
tương ứng một lỗi đã nhìn thấy trên màn hình — không phải lý thuyết:

| # | Hiện tượng đã thấy | Luật | Mã check |
|---|---|---|---|
| 1 | Template ít cảnh/hiệu ứng rồi lặp lại | ≥ 8 cảnh, ≥ 6 "look" khác nhau | `scene_variety` |
| 2 | Cảnh giống nhau đứng cạnh nhau ở các slide liên tiếp | Không có 2 cảnh kề nhau cùng look trong thứ tự soạn; solver đã tự tránh khi lặp | `look_adjacency` |
| 3 | Clip stock chiếu đi chiếu lại | ≤ 2 cảnh `video_background`, không trùng clip | `photoless_repetition` |
| 4 | Ảnh nhỏ quá bé so với nền | Slot ảnh ≥ 8% canvas (grid ≥ 6 slot: ≥ 5%); tổng diện tích ảnh mỗi layer_scene ≥ 35% (layout `textRequired`: ≥ 25%) trừ khi nền là ảnh full-bleed | `photo_coverage` |
| 5 | Ảnh nổi trên nền đen tuyền, cảm giác trống rỗng | `mask_reveal`/`memory_wall` phải khai `params.background` (hex, luma ≥ 20) — engine đã hỗ trợ, mặc định vẫn đen để không đổi phim cũ | `canvas_background` |
| 6 | Slide ảnh lệch một bên, nửa còn lại trống | Layout `textRequired` (photo_left_text_right, text_left_photo_right, collage_cluster_text, polaroid_feature, journey_duo, welcome_title_page) phải luôn có chữ ở cảnh gốc và MỌI variant; cảnh body phải khai `muteFallback` (layout cân, cùng số ảnh) để lần lặp hết-lời đổi bố cục thay vì bỏ trống nửa khung | `balanced_text` |
| 7 | Thiếu hiệu ứng mới Remotion/Blender | Mỗi template ≥ 1 cảnh signature hybrid (chỉ template `assets=1`, hoặc `gl_transition`; ≤ 1 cảnh Blender vì tốn nhiều phút render) | `signature_hybrid` |
| 8 | Bài dài → cảnh lặp câm hàng loạt | ≥ 2 cảnh body có `repeatable.variants` ≥ 2 | `repeat_depth` |
| 9 | Zoom to cắt mất mặt | Không hardcode `motion: zoom_*` trên slot `orient: portrait` — để motionPlanner (biết mặt ở đâu) quyết định | `face_safe_motion` |
| 10 | Look đè lên hình học không hợp lệ | Override chỉ được sửa slot đã có (không thêm/xoá/đổi tên), ảnh không được lệch khỏi canvas quá nửa, chữ phải nằm trong safe margin, ảnh không được che >20% một text slot; look khai mà không dùng, hoặc hai look ra cùng một khung, là warning | `look_overrides` |
| 11 | Look trỏ vào hư vô | `scene.look`, `muteFallback.look`, `variant.look` phải trỏ tới look recipe có khai | `look_reachable` |
| 12 | Stand-in mập mờ | `muteFallback`/variant chỉ được khai `look` HOẶC `layout`, không cả hai | `look_fallback_shape` |
| 13 | Cùng một cảnh mở ở nhiều recipe | `scene.params` của hiệu ứng ảnh đơn phải hợp lệ theo `EFFECT_PARAMS`; params trên hiệu ứng không đọc chúng là warning | `effect_params` |
| 14 | Câu thủng lỗ ("Từ  đến hôm nay") | Brief có thể bỏ trống `{{meetingPlace}}` / `{{yearsTogether}}` và không có chữ trung tính nào thay được. Trường chữ nào (`text.*`, `captionPattern`, ở cảnh gốc, variant, muteFallback) có câu cần token đó thì phải có thêm ít nhất một biến thể không cần. Lúc build, `completableVariants` (scripts/lib/copyVariants.mjs) bỏ câu brief không điền đủ, và ưu tiên câu nhắc đến điều khách đã nhập | `optional_token` |

Ngưỡng số nằm ở `scripts/lib/rules/thresholds.mjs` (khối "story-template authoring
rules"). Logic check ở `scripts/lib/rules/templateRules.mjs`.

## Chạy lint

```bash
node scripts/lintStoryTemplates.mjs                       # toàn bộ story-templates/
node scripts/lintStoryTemplates.mjs --template story-templates/warm-film-01.json
```

`test/story-template-rules.test.mjs` chạy cùng bộ check trong `npm run test:unit`, nên
template vi phạm sẽ đỏ CI chứ không đợi tới lúc render cho khách.

## Các cơ chế engine đi kèm (đã có sẵn, template chỉ cần dùng)

- **`params.background`** trên `mask_reveal` / `memory_wall`: hex `#RRGGBB`, thay nền
  đen cứng của canvas (src/buildFfmpegCommand.ts — `canvasBackground()`).
  applyStoryTemplate truyền `scene.params` qua nguyên vẹn.
- **`muteFallback`** trên cảnh của recipe: khi solver lặp một cảnh quá số variant tác
  giả viết, cảnh được "mute" (bỏ lời). Với layout nửa-chữ-nửa-ảnh, mute = nửa khung
  trống — `muteFallback` khai layout thay thế (vd `full_bleed_quote`, `photo_duo`,
  `paper_collage`) cùng số ảnh, solver tự áp (scripts/lib/recipeShotList.mjs `mute()`).
- **Cap lặp là luật cứng trong solver**: `repeatable.maxRepeats` giờ áp cho cả vòng
  cycle authored (trước chỉ áp cho substitute). `mask_reveal` và mọi cảnh hybrid
  (renderer+template) bị cap 1 lần/phim — chúng là dấu chấm câu, không phải đoạn văn.
- **Ken-burns face-safe**: `kenburns_*` giờ nhận `faceSafeMaxZoom` + `faceBox` như
  `slow_zoom_*`; biểu thức crop theo mặt đã được quote đúng (lỗi
  `No such filter: 'min(iw-ow'` khi ảnh có faceBox rơi vào slide zoompan đã sửa).
- **motionPlanner** không còn coi ảnh chưa phân tích mặt là "ảnh chi tiết" để đẩy zoom
  mạnh nhất — thiếu dữ liệu thì đi motion nhẹ (0.025).

## Recipe looks — thư viện giữ hình học, recipe giữ cá tính

`layouts/library.json` giữ **primitive**: các khung toạ độ luôn hợp lệ trên canvas
1920×1080. Recipe khai `looks` — mỗi look chọn một primitive rồi khoác lên nó hình học
được nhích nhẹ, khung viền, sắc độ ảnh, nhịp vào. Cảnh trỏ tới look thay vì layout trần:

```jsonc
"looks": {
  "bride_arch": {
    "intent": "cô dâu, thành một thẻ ảnh bo góc trên nền kem",
    "layout": "text_left_photo_right",
    "layoutOverrides": {
      "photoSlots": { "hero": { "x": 1090, "y": 90, "width": 700, "height": 900 } }
    },
    "frame": "arch",                        // tên preset trong layoutPresets, hoặc object
    "photoTreatment": { "saturation": 0.92 }, // → ImageSceneLayer.grade, KHÔNG phải technicalColor
    "motion": { "stagger": 0.14 }
  }
}
```
```jsonc
{ "id": "s03_bride", "effect": "layer_scene", "look": "bride_arch", "photoSlots": [...] }
```

Thứ tự merge (`scripts/lib/lookResolver.mjs`, một nơi duy nhất — lint và build dùng chung):

```
library layout  →  look.layoutOverrides  →  scene.photoSlots/text
frame: scene slot → look.frame → layout slot → layoutPresets → designTokens.framePreset
```

Ràng buộc quan trọng nhất: **override chỉ được sửa slot đã tồn tại**. `photoDemand()` tính
ngân sách ảnh bằng `layout.photoSlots.length`, nên số slot cố định là thứ cho phép cả tầng
solver không cần biết look tồn tại. Luật `look_overrides` (V2/V3) chặn việc này ở CI.

`scene.layout` vẫn dùng được bình thường và không bị bỏ — recipe chuyển sang look từng cái
một, và một recipe có thể trộn cả hai. Cảnh nào dùng đúng layout thư viện thì cứ khai
`layout`; chỉ tạo look khi recipe thực sự có cá tính riêng ở beat đó.

Đo lường: `signatureCount` (số khung hình khác nhau) / `layoutCount` (số primitive) /
`effectCount`. Không đếm số look — hai look chỉ khác cái viền không phải hai khung hình,
và luật `look_overrides` sẽ cảnh báo nếu chúng resolve ra cùng một fingerprint.

### Cảnh kết — khối `closing` (2026-12-17)

Trước đây renderer ép **mọi** cảnh kết thành cùng một hình: ảnh kết tràn khung + phủ đen
42% + tên chữ trắng. Render 25 recipe trên cùng một bộ ảnh cho thấy 113/300 cặp có cảnh kết
SSIM ≥ 0.9. Giờ look của cảnh kết khai thêm khối `closing` để tự chọn cách trình bày:

```jsonc
"closing_names_lacquer": {
  "layout": "closing_names",
  "layoutOverrides": { "textSlots": { "names": { "x": 860, "width": 860 } } },
  "closing": {
    "backdrop": "inset",                 // "photo" (mặc định) | "fill" | "inset"
    "fill": "#8E2F27",                   // fill/inset: màu nền (mặc định: nền theme)
    "photo": { "x": 240, "y": 120, "width": 520, "height": 840 },  // inset: VÙNG ảnh được dùng
    "frame": { "radius": [260, 260, 0, 0], "border": 8, "borderColor": "#E7D4A8" },
    "ink": "#E7D4A8"                     // màu chữ; bỏ trống thì tự tính theo nền
  }
}
```

- `photo`: ảnh tràn khung dưới `scrim` `{ color, opacity, x?, y?, width?, height? }` — có
  x/y/width/height thì thành một dải/thẻ, không có thì phủ cả khung.
- `fill`: chỉ có chữ trên nền, không ảnh.
- `inset`: ảnh kết đặt trong khung. `photo` là **vùng cho phép**, không phải kích thước cố
  định: nếu cắt ảnh theo đúng vùng đó sẽ cắt mặt quá ngưỡng `FACE_SAFE_MAX_CROP_LOSS` (renderer
  sẽ chuyển sang `contain` → ảnh nhỏ lọt thỏm giữa khung viền), builder thu khung về phía tỷ lệ
  của chính ảnh, vừa đủ, căn giữa trong vùng, và bo góc được kẹp theo khung mới. Một recipe
  không biết trước ảnh kết của khách là ngang hay dọc — vùng dọc vẫn đúng với ảnh ngang.

Cảnh kết luôn chỉ dùng **ảnh kết đã giữ riêng** (`endingPhoto`), không bao giờ lấy từ pool —
khối `closing` không đổi ngân sách ảnh. Luật V8 (`validateClosing`) chặn ở lint: key lạ,
màu sai định dạng, ảnh inset ra ngoài canvas, ảnh inset đè lên chữ (>5% ô chữ), `scrim` ở
backdrop không phải `photo`. Khối `closing` trên cảnh không phải cảnh kết là lỗi.

Kiểm tra bằng mắt: `npm run audit:recipe-similarity -- --project <dir> --positions closing`
render cảnh kết của mọi recipe trên cùng bộ ảnh và báo cặp trùng. Hãy thử với **cả** một bộ
có ảnh hero ngang lẫn một bộ có ảnh hero dọc.

### Cảnh mở — `params` của hiệu ứng và `panels` của look (2026-12-17)

Cùng bài render đó: 17/300 cặp có cảnh mở SSIM ≥ 0.9, chia làm 3 cụm. Mỗi cụm là một hiệu
ứng/layout được dùng y nguyên ở nhiều recipe: `dark_feather` ×4, `full_bleed_quote` ×5,
`moving_background_echo` ×2. Cả ba chỗ giờ đều có núm để recipe tự xoay:

**Hiệu ứng ảnh đơn đọc `scene.params`** (bảng `EFFECT_PARAMS` trong `engineCapabilities.mjs`).
`tilt_shift` và `portrait_reflection` được thêm vào sau, khi render toàn bộ thân phim cho thấy hai
công thức nhận cùng một ảnh thì ra cùng một khung (0.995 và 0.93):

| Hiệu ứng | Param | Tác dụng |
|---|---|---|
| `dark_feather` | `background` `#rrggbb` | màu mà viền ảnh tan vào (mặc định: đen) |
| | `scale` 0.5–1 | cỡ ảnh so với mặc định |
| | `align` `left\|center\|right` | ảnh lệch một bên; chữ và đường kẻ chuyển sang bên còn lại |
| `moving_background_echo` | `tone` `light\|dark` | nền mờ phía sau sáng (mặc định) hay tối |
| `tilt_shift` | `axis` `horizontal\|vertical` | dải nét nằm ngang (mặc định) hay đứng thành cột quanh cặp đôi |
| | `blur` 6–30 | độ mờ phần ngoài dải nét (mặc định 14) |
| | `background` `#rrggbb` | bật kiểu **ảnh in**: khung đã làm mờ thu nhỏ thành ảnh có viền giấy, đổ bóng, đặt trên trang màu này |
| | `mat` `#rrggbb` | màu viền giấy của ảnh in (mặc định `#FFFDFC`) |
| | `size` 0.6–0.95 | cỡ ảnh in so với khung (mặc định 0.8) |
| | `tilt` −6–6 | nghiêng ảnh in theo độ (mặc định 0) |
| `portrait_reflection` | `background` `#rrggbb` | phông trơn kiểu studio, sàn tối hơn 10%, thay cho nền ảnh mờ |
| `photo_strip_up` | `position` `left\|center\|right` | dải dọc nằm bên nào (mặc định: giữa) |
| `photo_strip_left`, `photo_strip_right` | `align` `top\|center\|bottom` | dải ngang nằm cao hay thấp (mặc định: giữa) |
| cả ba `photo_strip_*` | `mat` `#rrggbb` | màu viền và khe giữa các ảnh (mặc định: kem `#F7F2E8`) |
| | `background` `#rrggbb` | tường trơn thay cho ảnh đầu tiên làm mờ |
| | `size` 0.6–1 | cỡ ô ảnh so với mặc định |
| | `tilt` −6–6 | nghiêng dải theo độ, như dán vào sổ |

Với `dark_feather`, `tilt_shift` và `photo_strip_*`, không khai `params` thì filter giữ y hệt bản cũ, từng byte
(echo và portrait_reflection thì đổi cả mặc định, vì sửa lỗi thẻ trắng bên dưới). Renderer đọc lỏng: giá trị sai
được coi như không khai, không làm hỏng lượt render. Chặn là việc của lint.
`moving_background_echo` giờ in ảnh đúng tỷ lệ gốc của ảnh, thay vì nhét ảnh vào một thẻ
trắng khổ dọc. Khi có phụ đề dưới, ảnh được nâng lên, nằm trên dải chữ.
`portrait_reflection` cũng có lỗi thẻ trắng giống vậy: ảnh dọc đứng giữa hai mảng trắng rộng
hơn chính nó. Giờ ảnh được in đúng tỷ lệ, chân vẫn đứng trên đường sàn cũ.

Luật lint `effect_params`:
- Param sai trên hiệu ứng có trong bảng là **lỗi**.
- `params` trên một hiệu ứng ảnh đơn **không** có trong bảng là **warning**: bản build chưa
  bao giờ chuyển chúng cho renderer. Hiện chưa recipe nào dính.
- Cảnh **hybrid** (`renderer` + `template`) không thuộc luật này. `effect: "still"` của
  chúng chỉ là nhãn giữ chỗ; nhánh hybrid chuyển **nguyên** `params` cho template Remotion/Blender
  (`checker_mosaic` đọc `columns`/`rows`, `glass_frame` đọc `tint`, `kinetic_typography` đọc
  `title`/`subtitle`/`color`…). Bản đầu của luật này nhìn nhầm nhãn `still` nên báo sai 7 cảnh hybrid.
- Hiệu ứng montage (`photo_strip_*`, `film_roll_*`, `collage_grid`…) luôn nhận nguyên `params`.
  Lint chỉ kiểm giá trị của những hiệu ứng có trong bảng (`photo_strip_*`), không cảnh báo phần còn lại.

**Ảnh dọc bị đổi hiệu ứng vẫn giữ chất của hiệu ứng.** Ảnh dọc (hoặc ảnh mà khung cắt sẽ cắt mặt)
trên một hiệu ứng phải cắt khung thì bị chuyển sang `portrait_blur_background`. Trước đây việc chuyển
đó bỏ hẳn hiệu ứng, nên `dream_glow`, `mirror_split`, `prism_split`, `spotlight_focus` ra cùng một
khung nền mờ (0.991). Giờ renderer giữ phần không cần cắt:
- `dream_glow`, `prism_split`, `spotlight_focus`: lớp sáng/tách màu/đèn rọi phủ lên khung nền mờ.
- `mirror_split`: ảnh dọc hoặc vuông thành cặp đôi gương soi (ảnh và ảnh lật, mỗi bên nửa khung,
  giữ trọn bề ngang ảnh). Ảnh ngang bị đổi vì mặt thì dùng đèn rọi, như khi đường gương cắt qua mặt.
- `tilt_shift` có `params.background` (kiểu ảnh in): ảnh in không cần cắt, nên được in **nguyên ảnh**
  đúng tỷ lệ gốc, có dải nét đặt theo mặt, thay vì rơi về khung nền mờ. Không có `background` thì
  giữ khung nền mờ trơn như cũ.
Ảnh recipe tự chọn `portrait_blur_background` thì không đổi.

**Look có thể thay `panels` của layout** (`layoutOverrides.panels`). `full_bleed_quote` có
sẵn một dải phủ đáy. Một look có thể thay hẳn danh sách đó, ví dụ thành cột bên trái, dải
trên, thẻ góc hay viền mat:

```jsonc
"full_bleed_quote_gutter": {
  "layout": "full_bleed_quote",
  "layoutOverrides": {
    "panels": [{ "x": 0, "y": 0, "width": 640, "height": 1080, "color": "#17171B", "opacity": 0.88 }],
    "textSlots": { "quote": { "x": 110, "y": 360, "width": 470, "height": 340, "align": "left" } }
  }
}
```

Panel không tốn ảnh. Luật V9 (`validatePanels`) chặn những panel mà renderer không vẽ được:
- tọa độ không phải số, hoặc nằm ngoài canvas;
- màu sai định dạng;
- `opacity` ngoài khoảng 0..1;
- `z` khác `"over_photos"`.

Nhớ chuyển ô chữ vào trong panel mới: V9 không kiểm tra chuyện đó.

Kiểm tra: `npm run audit:recipe-similarity -- --project <dir> --positions opening`.

## Ghi chú layout library

- `textRequired: true` trong `layouts/library.json` đánh dấu layout mà chữ là một nửa
  bố cục. Thêm layout mới kiểu này thì phải thêm cờ, lint mới biết đường bắt.
- Các slot quá nhỏ đã được nới (2026-07-18): `invitation_row` 4×360×510,
  `journey_duo.accent` 380×520, `polaroid_feature.feature` 900×870,
  `quad_grid_caption.wide` 520×330, `duo_tinted_spread` 2×800×520.

### Bảy primitive lệch lưới (2026-07-31)

Thư viện có thêm bảy layout cố ý phá lưới: `overlap_stack_duo`, `inset_card_hero`,
`circle_trio_stagger`, `diagonal_staircase_trio`, `golden_column_pair`,
`stacked_horizon_trio`, `offset_portrait_hero`. Mô tả từng cái ở
[docs/generation-guide.md](generation-guide.md) §5. Ba luật khi dùng chúng:

- **Không đặt `frame` toàn cục lên look mặc primitive tự sở hữu frame.**
  `circle_trio_stagger`, `overlap_stack_duo`, `inset_card_hero` gắn frame ngay trên photo
  slot. Precedence `def.frame → resolvedFrame → slot.frame` khiến frame ở cấp look **xoá
  im lặng** medallion tròn hoặc mép card — không lỗi, không cảnh báo, chỉ mất hình.
- **Resize slot tròn thì phải override luôn `frame`** với radius bằng nửa cạnh mới. Slot
  600px đeo `circleMedallion` (radius 260) ra hình bo góc chứ không phải hình tròn. Cách
  sạch: khai preset tròn riêng trong `layoutPresets` của recipe.
- **`stacked_horizon_trio` chỉ dùng khi mọi request là `orient: "landscape"`.** Ba dải
  ngang cắt xuyên mặt nếu nhận ảnh dọc. Giữ aspect từng dải ≤4:1 và coverage ≥50%.

Hai primitive `offset_quad_pinwheel` và `filmstrip_band` có trong thư viện nhưng **chưa
được dùng**: chúng đưa photo demand lên 4 và 5, tức đổi ngân sách của solver.

### Trùng hình học không hiện ra ở `visualSignature`

`compositionUniquenessAudit` (trong `scripts/adoptNewPrimitives.mjs`) tính cả `frame` và
`photoTreatment`, nên **hai recipe vẽ đúng cùng một bộ khung hình vẫn qua được nó** miễn là
khác lớp áo. Thước đo hình học thuần là `authored.shared` trong
`scripts/lib/geometrySignature.mjs`, và `test/layout-geometry.test.mjs` khoá nó ở `<=30`.
Khi cho hai recipe cùng dùng một layout, hãy cho mỗi recipe một `layoutOverrides` **riêng** —
override giống hệt nhau nghĩa là cùng một hình.

## Khi thêm template mới

1. Viết template như cũ (xem `story-templates/warm-film-01.json` làm mẫu đầy đủ:
   `muteFallback`, `params.background`, cảnh hybrid, variants). Muốn recipe có nhận diện
   riêng thì thêm `looks` — `story-templates/jmii-silk-botanical-01.json` là mẫu đã
   chuyển hoàn chỉnh (7 look, quiet fallback tách đôi).
2. Chạy `node scripts/lintStoryTemplates.mjs --template <file>` tới khi sạch, rồi
   `npm run test:unit` — có 2 luật lint **không** kiểm (tổng opacity overlay ≤ 0.3 và
   `transitionGrammar.limits`), chỉ `test/template-recipes.test.mjs` bắt.
3. Màu `params.background` gợi ý theo theme: white_weddings `#4A4139`, dark_film
   `#2B2B32`, editorial_bold `#34322E`, warm_film `#3B332B`, modern_teal `#2F3B3A`.
