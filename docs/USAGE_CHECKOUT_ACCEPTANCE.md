# 預借確認借出 → 使用紀錄驗收

工作分支：`fix/reservation-checkout-usage-count`（勿直接部署正式站）

## 計次規則（已實作）

| 動作 | 使用紀錄 | usage_count |
| --- | --- | --- |
| 預借送出／核准／拒絕／取消 | 不新增 | 不變 |
| 確認借出成功 | 新增 1 筆來源「預借借出」 | +1 |
| 同一預借單重送確認借出 | 仍 1 筆 | 不加 |
| 歸還 | 保留原紀錄 | 不加 |

去重依據：`hkp_usage_records.reservation`（預借單固定 record id）+ unique index。  
一致性：優先走 PocketBase hook `$app.runInTransaction`（`/api/hkp/staff/reservation-checkout`）。Vercel `/api/staff/checkout` 會先呼叫該 hook；hook 不存在時才用 REST fallback（unique 先寫入 + 修復缺漏，**不是**資料庫交易）。

## 需要的 migration（最小、不新增 Collection）

對**測試庫**執行：

```bash
node scripts/migrate-usage-reservation-link.mjs          # dry-run
node scripts/migrate-usage-reservation-link.mjs --apply  # 套用
```

新增欄位：

- `hkp_usage_records.reservation` → relation `hkp_reservations`
- `hkp_usage_records.source` → text（預借借出／手動）
- unique index `idx_hkp_usage_records_reservation`

正式庫需另以 `--allow-prod` 明確執行，且應先在測試庫驗證。不回填歷史預借。

Hook 部署：更新主機 `pb_hooks/staff_borrow.pb.js`（含 `reservation-checkout`），見 `docs/POCKETBASE_HOOKS_DEPLOY.md`。

## 自動化測試（隔離庫）

```bash
# 必須是含 hkp_* 的隔離庫（本機舊 pb_data 的 assets/usage_records 不夠）
# .env.local 的 POCKETBASE_URL 指向該庫；可不設經辦帳密（會自動建 TMP staff）
node scripts/migrate-usage-reservation-link.mjs --apply
node scripts/test-reservation-checkout-usage.mjs
```

腳本只建立 `TMP-CHK-*` 財產，測完刪除；拒絕正式 `keson.pro`（除非 `--allow-prod`）。  
目前 repo 內 `pb_data` 為舊未加前綴 schema，**不能**當成這次驗收庫。

## 介面怎麼驗收

1. 用測試庫登入經辦／管理員。
2. 公開預借一筆 **TMP** 財產 → 工作台按核准：畫面自動切到「已核准／待借出」，該筆顯示「確認借出」；舊的已核准單也在此分頁。使用紀錄仍無此筆、財產次數不變。
3. 按「確認借出」：後端成功後才切到「借用中／逾期」；使用紀錄出現 1 筆（財編、名稱、借出時間、使用人、單位、用途、預借單號、來源「預借借出」），次數 +1。失敗只顯示錯誤，可重試，清單不假裝已借出。
4. 再按一次確認借出（或連點）：仍 1 筆、次數不變。
5. 確認歸還：紀錄仍在，次數不再增加。
6. 手動使用登記仍可新增，來源顯示為手動／非預借借出。

## 修改檔案

- `server/handlers/staffCheckout.js`
- `pb_hooks/staff_borrow.pb.js`
- `services/usageService.js`
- `js/app.js`
- `scripts/migrate-usage-reservation-link.mjs`
- `scripts/test-reservation-checkout-usage.mjs`
- `docs/USAGE_CHECKOUT_ACCEPTANCE.md`
