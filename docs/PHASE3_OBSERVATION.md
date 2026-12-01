# Phase 3 穩定觀察期（3A.2 後）

**正式站：** https://hk-property.vercel.app/  
**觀察區間：** 2026-09-22 ～ 2026-09-25（UTC+8）  
**起點：** 3A.2 驗收通過  
**禁止：** 進入 3B、刪 Collection、改 schema、清歷史、完整破壞性 Production smoke、部署（除非 P0／P1）  
**QR：** 維持 `deferred`（`FEATURES.qrScanner = false`）

日常健康檢查**不得**建立測試預借，也**不得**增加 `usage_count`。

原始資料匯出（唯讀）：

- `docs/exports/phase3_observation/smoke-impact-audit.json`
- `docs/exports/phase3_observation/usage-count-reconciliation.json`
- `docs/exports/phase3_observation/auth-400-investigation.json`
- `docs/exports/phase3_observation/prod-nondestructive-smoke.json`
- `docs/exports/phase3a/prod-smoke-results.json`

觀察期收斂報告：`docs/PHASE3_OBSERVATION_ACCEPTANCE.md`（09/24–09/25 每日檢查仍待補完後定稿）。

---

## 0. Smoke 唯讀稽核（2026-09-23 00:16 UTC+8 附近）

### 0.1 結論

成功的 3A.2 Production smoke **使用了原始 390 筆正式財產**，標記為：

> **可能污染正式使用次數**

| property_id | 測試前 usage_count | 測試後／目前 usage_count | 目前狀態 | 污染標記 |
| --- | --- | --- | --- | --- |
| `1000344000` | **3** | **4**（目前仍為 4） | `available` | **可能污染正式使用次數** |
| `820091001` | —（僅被選取） | 0（未變） | `available` | 選取但流程未完成（`asset_already_reserved`，無新增預借） |

關聯紀錄現況（**暫不刪除、不修改**）：

| 項目 | `1000344000` | `820091001` |
| --- | --- | --- |
| reservation record ID | **無殘留**（cleanup 已刪該次預借列；export 未保存當下 ID） | 無（未建立） |
| usage record ID | **無殘留**（cleanup 依 note 刪除；但資產計數未回滾） | 無 |
| operation log ID（以 `asset =` 查詢） | **目前無連結列** | 無 |
| 是否仍 available | **是** | **是** |

同次 smoke 建立之 TMP 資產（`q6rzxf1vxoj55cp`、`unjeu75at8e5tt3`、`mxwaz3alajaf4an`）目前**皆不存在**（已硬刪或清理後消失）；實體總數仍為 **393**。

未輸出：借用人姓名、電話、token、驗證碼。

### 0.2 修正方案狀態（資料對帳後）

負責人決定採「資料對帳後修正」，觀察期內 **只 dry-run，不直接修改**。

**對帳模型（已更正）：**

```
usage_count = imported_baseline_count + post_cutover_usage_records
```

- **禁止** `usage_count = usage_records 數量`。  
- 舊 390 筆的 `usage_count` 為匯入歷史累計；明細未完整存在 `hkp_usage_records`。  
- `usage_records = 0` **≠** 歷史使用次數為 0。  
- 切換時間（文件）：`cutover_time = 2026-09-15T16:43:00.000Z`（Phase 3A Production）。

正式修正條件（須全部成立，且須 **2026-09-25 後**負責人再次確認）：

1. 現有 usage_count 仍為 **4**
2. 財產 **available**
3. 無未完成 reservation
4. 證據鏈支持基準 **3**（smoke 前已保存）
5. 只改 **4→3**（**不得改為 0**）
6. 建立 operation log `usage_count_reconciliation`
7. 負責人明確確認

### 0.3 usage_count 對帳 dry-run（2026-09-23，模型已更正）

工具：`scripts/reconcile-asset-usage-count.mjs`  
匯出：`docs/exports/phase3_observation/usage-count-reconciliation.json`

| 欄位 | 值 |
| --- | --- |
| cutover_time | `2026-09-15T16:43:00.000Z` |
| imported_baseline_count | **3** |
| post_cutover_usage_records | **0** |
| current_usage_count | **4** |
| expected_usage_count | **3** |
| unexplained_delta | **+1** |
| evidence_source | prod-smoke before=3/after=4；smoke-impact-audit |
| **建議修正** | **4→3（禁止改為 0）**；09/25 後確認才執行 |

說明：smoke 完成借出後 cleanup 刪列未回滾計數 → 測試副作用，不是「明細為 0 所以改成 0」。

### 0.4 PocketBase Auth 400 調查（09/23）

匯出：`docs/exports/phase3_observation/auth-400-investigation.json`

| 項目 | 結果 |
| --- | --- |
| HTTP status | **400**（不是 429） |
| PB message | `Failed to authenticate.` |
| PB code | 400 |
| listAuthMethods | OK（password enabled） |
| 單次 admin 登入 | 失敗（僅一次，無暴力重試） |
| 分類 | `auth_rejected_400_check_credentials_or_auth_method` |
| 是否標限流 | **否** |
| 後續 | 若恢復成功→偶發；若持續 400→**P1**、停止 3B |

### 0.2bis 舊方案表

| 方案 | 狀態 |
| --- | --- |
| 4→3（smoke 基準回復） | **建議**；觀察期結束後執行 |
| 改為 0 | **禁止** |
| Production 完整 TMP 借還 | **不做**；見測試分級 |

### 0.5 3B 可評估 schema（本觀察期不改）

- `legacy_usage_count` 或 `usage_count_baseline`  
- 用途：顯式保存匯入歷史基準，避免再用 records 總數覆蓋。

---

## 1. 觀察規則（每日）

允許：

- GET 首頁／公開 API
- 未登入 401／403 探測
- staff／admin **登入驗證後立刻登出**（不建立預借／不借出）
- 讀取 active／soft-deleted／實體筆數與指紋
- `node scripts/phase3-prod-nondestructive-smoke.mjs`
- `node scripts/reconcile-asset-usage-count.mjs --property-id=1000344000`（dry-run）

禁止：

- 破壞性 Production smoke（`phase3a-prod-smoke.mjs` 已改為直接 ABORT）
- 建立測試預借或 TMP 財產（Production）
- 修改 schema／刪 Collection／清 logs
- `--apply` 修正 usage_count（觀察期）
- 非 P0／P1 部署
- 進入 3B

---

## 2. 每日紀錄表

預期指紋：`421e9ee0b22544a47ecf3ec0be3beeb7d0b73f97accf026e3f5e8c14af423132`

### 2026-09-22（3A.2 部署日）

| 項目 | 結果 |
| --- | --- |
| Production 可開啟 | PASS（部署 Ready） |
| 公開 API 390 | PASS |
| 預借是否成功 | PASS（smoke 曾成功；**正式財產**） |
| staff／admin 登入 | PASS（smoke） |
| 4xx／5xx 摘要 | smoke 前期失敗：TMP `asset_unavailable`（預期）；正式資產一次 `asset_already_reserved` |
| PocketBase 連線錯誤 | 無（smoke／部署當下） |
| rate limit 誤擋 | 未觀察到誤擋公開列表 |
| active／soft-deleted／實體 | 390／3／393 |
| 指紋 | 一致 |
| 新增正式預借／借出／歸還 | smoke 各 1 次（cleanup 已刪 reservation／usage 列） |
| 資料狀態異常 | **usage_count 1000344000：3→4 殘留** |
| 是否需要回滾 | **否**（系統可用；計數修正待確認） |

### 2026-09-23（觀察日 1 — 唯讀稽核 + 對帳 dry-run）

| 項目 | 結果 |
| --- | --- |
| Production 可開啟 | PASS（HTTP 200） |
| 公開 API 390 | PASS（`totalItems=390`） |
| 預借是否成功 | **未測**（觀察期禁止新建測試預借） |
| staff／admin 登入 | 稍早 PASS；稍後 nondestructive smoke 遇 PB auth 400（疑限流，公開 API 仍正常） |
| 4xx／5xx 摘要 | 未登入 staff／admin API → 401（預期） |
| PocketBase 連線錯誤 | 無（公開路徑） |
| rate limit 誤擋 | 公開列表無誤擋；auth 可能觸發限流 |
| active／soft-deleted／實體 | 390／3／393 |
| 指紋 | 一致 |
| 新增正式預借／借出／歸還 | 本檢查 **0** |
| usage_count 對帳 | 模型更正後：**expected=3、current=4、delta=+1**；建議 **4→3（禁止 0）**；觀察期不執行 |
| Auth 400 | 調查完成：HTTP **400**／`Failed to authenticate.`／**非 429**；續觀察 |
| 資料狀態異常 | `1000344000` usage_count=4（smoke 副作用） |
| 是否需要回滾 | **否** |

### 2026-09-24（觀察日 2）

| 項目 | 結果 |
| --- | --- |
| Production 可開啟 | （待填） |
| 公開 API 390 | （待填） |
| 預借是否成功 | 未測（禁止測試預借） |
| staff／admin 登入 | （待填） |
| 4xx／5xx 摘要 | （待填） |
| PocketBase 連線錯誤 | （待填） |
| rate limit 誤擋 | （待填） |
| active／soft-deleted／實體 | （待填） |
| 指紋 | （待填） |
| 新增正式預借／借出／歸還 | （待填，僅統計真實流量／不得製造） |
| usage_count 對帳 dry-run | （待填） |
| 資料狀態異常 | （待填） |
| 是否需要回滾 | （待填） |

### 2026-09-25（觀察日 3／收斂）

| 項目 | 結果 |
| --- | --- |
| Production 可開啟 | （待填） |
| 公開 API 390 | （待填） |
| 預借是否成功 | 未測或僅真實流量觀測 |
| staff／admin 登入 | （待填） |
| 4xx／5xx 摘要 | （待填） |
| PocketBase 連線錯誤 | （待填） |
| rate limit 誤擋 | （待填） |
| active／soft-deleted／實體 | （待填） |
| 指紋 | （待填） |
| 新增正式預借／借出／歸還 | （待填） |
| usage_count 對帳 dry-run | （待填） |
| 資料狀態異常 | （待填） |
| 是否需要回滾 | （待填） |

收斂日另執行（仍非破壞性，**不**自動改 usage_count／不進 3B）：

- `npm run lint`
- `npm run build`
- `npm run test:prod:nondestructive`
- staff／admin 權限測試
- active 390／soft-deleted 3／實體 393／指紋
- `npm run reconcile:usage-count -- --property-id=1000344000`

完成後寫入 `docs/PHASE3_OBSERVATION_ACCEPTANCE.md`（須分開呈現財產完整性、usage 對帳、真實流量、4xx／5xx、權限、是否建議修正 1000344000、是否建議 3B）。

---

## 3. 測試分級（已落地腳本；觀察期不部署前端）

### Preview

- 腳本：`scripts/phase3a-preview-flow-smoke.mjs`
- 必須設定 `PREVIEW_URL`（非 Production host）
- 可建立 `PREVIEW-TMP-*`／測試 TMP，測後軟刪
- **偵測 Production URL 立即中止**（無 force 參數）
- 完整公開借還 TMP：目前 API 仍擋 TMP；完整 loop **deferred**（不做 Production 自動 TMP 借還）

### Production

- 腳本：`scripts/phase3-prod-nondestructive-smoke.mjs`（`npm run test:prod:nondestructive`）
- 只允許：首頁 GET、公開 390、搜尋、未登入 401、staff→admin 403、admin 讀取、清冊／指紋
- **不**建立 reservation／usage、**不**借出歸還、**不**增刪財產

### 舊入口

- `scripts/phase3a-prod-smoke.mjs` → **永久 ABORT**，引導改用上述腳本
- 共用守衛：`scripts/smoke-env-guard.mjs`

---

## 4. 回滾與升級閘門

- 觀察期**不建議回滾**目前 Production（功能正常）。  
- 僅在 P0／P1（站點掛掉、指紋／390 異常、權限漏洞）才部署修復。  
- **不得**在觀察期執行 3B、自動修改 usage_count、刪 Collections、清歷史。  
- 觀察期滿、`PHASE3_OBSERVATION_ACCEPTANCE.md` 產出，且你再次確認後，才規劃 3B。
