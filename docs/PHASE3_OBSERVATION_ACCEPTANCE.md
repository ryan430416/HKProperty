# Phase 3 觀察期收斂報告（Acceptance）

**正式站：** https://hk-property.vercel.app/  
**觀察區間：** 2026-09-22 ～ 2026-09-25（UTC+8）  
**文件狀態：** 內容框架與關鍵結論已依 09/23 對帳修正寫入；**09/24、09/25 每日健康檢查仍待補完後由負責人確認定稿**。  
**禁止自動執行：** usage_count 修正、改 schema、刪 Collections、清歷史、破壞性 Production smoke、進入 3B。

系統切換時間（文件記錄，非 schema 欄位）：

- `cutover_time`：**2026-09-15T16:43:00.000Z**
- 來源：`docs/PHASE3A_PRODUCTION_ACCEPTANCE.md`（Phase 3A Production merge／Ready）

---

## 1. 財產編號完整性

| 檢查 | 結果（09/23 唯讀） |
| --- | --- |
| active／使用中 | **390** |
| 財產編號指紋 | `421e9ee0b22544a47ecf3ec0be3beeb7d0b73f97accf026e3f5e8c14af423132`（一致） |
| 原始編號被修改 | **否** |

---

## 2. 財產狀態完整性

| 檢查 | 結果（09/23 唯讀） |
| --- | --- |
| soft-deleted | **3**（`PROD-SMOKE-TMP-*`） |
| 實體紀錄 | **393** |
| 公開 API `totalItems` | **390** |
| 狀態異常（卡在借出／逾期等系統性） | 觀察期公開路徑未發現；`1000344000` 為 **available** |

---

## 3. usage_count 對帳（正確模型）

### 3.1 觀念更正（必須）

1. **`usage_records = 0` 不代表歷史使用次數為 0。**  
   舊系統匯入的累計值沒有完整明細落在 `hkp_usage_records`。
2. **禁止** `usage_count = usage_records 數量`。
3. **正確：**  
   `usage_count = imported_baseline_count + post_cutover_usage_records`  
   （切換後每次成功 `checked_out` 才 +1，且 usage record 應保留。）

工具：`scripts/reconcile-asset-usage-count.mjs`  
匯出：`docs/exports/phase3_observation/usage-count-reconciliation.json`

### 3.2 `1000344000`

| 欄位 | 值 |
| --- | --- |
| imported_baseline_count | **3**（smoke 執行前保存的歷史基準） |
| post_cutover_usage_records（目前殘留） | **0** |
| current_usage_count | **4** |
| expected_usage_count | **3**（= 3 + 0） |
| unexplained_delta | **+1** |
| evidence_source | phase3a prod-smoke `before=3,after=4`；smoke-impact-audit |
| cutover_time | 2026-09-15T16:43:00.000Z |

判定敘事（必須）：

1. `usage_records=0` **不是**歷史為 0。  
2. **3** 是 Production smoke **執行前**已保存的歷史基準。  
3. smoke 完成一次借出 → **3→4**；cleanup 刪 reservation／usage 列但**未回滾** `usage_count`。  
4. **建議修正為 3，不是 0。**  
5. 執行時機：觀察期結束（2026-09-25）後，負責人再次確認；執行前若已不是 4 則立即停止。

正式修正 checklist（尚未執行）：

- [ ] usage_count 仍為 4  
- [ ] available  
- [ ] 無未完成 reservation  
- [ ] 只改 4→3  
- [ ] 不刪其他資料  
- [ ] operation log：`usage_count_reconciliation`（before/after/property_id/reason/evidence；無個資／token）

### 3.3 3B 可評估（觀察期不改 schema）

可選新增其一：`legacy_usage_count` 或 `usage_count_baseline`。本觀察期**禁止**改 schema。

---

## 4. 真實新增預借／借出／歸還數量

| 期間 | 預借 | 借出 | 歸還 | 備註 |
| --- | --- | --- | --- | --- |
| 3A.2 smoke（09/22） | 1（已 cleanup） | 1 | 1 | 正式財產 `1000344000`；計數 +1 殘留 |
| 觀察期日常檢查 | **0（禁止製造）** | 0 | 0 | 真實使用者流量待 09/24–09/25 補統計 |

---

## 5. 4xx／5xx 摘要

| 來源 | 結果 |
| --- | --- |
| 公開首頁／公開 API | 200（09/23） |
| 未登入 staff／admin API | **401**（預期） |
| PocketBase `authWithPassword`（09/23 調查） | **HTTP 400**，`Failed to authenticate.`，`pb_code=400`；**不是 429** |

---

## 6. 權限異常

| 檢查 | 結果 |
| --- | --- |
| 未登入管理 API | 401（預期） |
| staff 禁 admin（歷史 smoke） | 403（預期） |
| 觀察期是否新發現權限漏洞 | **否**（截至 09/23） |

---

## 7. PocketBase Auth 400 調查

匯出：`docs/exports/phase3_observation/auth-400-investigation.json`  
原則：最多一次密碼登入；不輸出帳密／token／完整 body。

| 項目 | 結果 |
| --- | --- |
| HTTP status | **400** |
| PocketBase message | `Failed to authenticate.` |
| PocketBase code | **400** |
| listAuthMethods | 成功；password enabled；無 MFA／OTP |
| 角色嘗試 | admin（單次） |
| 是否 429 | **否** → **不得標為限流** |
| 分類 | `auth_rejected_400_check_credentials_or_auth_method` |
| 連續登入 | 先前多支腳本密集 auth，可能觸發鎖定／暫時拒絕，但**未取得 429 證據** |
| 憑證錯誤 vs 暫時鎖定 | 訊息為通用 Failed to authenticate；**無法單次區分**；稍早同日曾登入成功 |
| 結論（09/23） | **偶發／待續觀察**。若 09/24–09/25 持續 400 → 列 **P1** 並停止 3B。若恢復成功 → 記為偶發。 |

---

## 8. P0／P1

| 等級 | 有無（截至 09/23） |
| --- | --- |
| P0（站點不可用、指紋／390 崩壞、嚴重權限洞） | **無** |
| P1（Auth 持續 400） | **尚未成立**（單次 400 + 曾成功；續觀察） |

---

## 9. 是否建議修正 `1000344000`／是否建議 3B

| 問題 | 建議（觀察期結束前） |
| --- | --- |
| 是否建議修正 usage_count 4→3 | **是（建議值 3，禁止 0）**，但 **09/25 後且負責人確認後才執行** |
| 是否建議進入 3B | **否**（觀察未滿；Auth 續觀；usage 修正未完成） |

---

## 10. 09/24–09/25 待補

- 每日 Production 開啟／公開 390／指紋／清冊筆數  
- Auth 是否恢復（單次驗證，禁暴力重試）  
- 真實預借／借出／歸還增量（若可唯讀統計）  
- `npm run lint`／`build`／`test:prod:nondestructive`／reconcile live dry-run  

定稿後由負責人確認；**仍不得自動**改 usage_count、進 3B、改 schema、刪 Collections。
