-- 0523. A changed price needs a reason in words at the database boundary too (QA-P23-01, product decision PD-P23-01).
--
-- THE GAP. A changed total must carry a reason. The application refuses a reason without a letter or number on every
-- checkout path (lib/billing/checkout-final-amount.ts, readAdjustmentReason). The two commands that write a new reason
-- only test nullif(btrim(reason), ''), so a caller that skips the application can still store ".", "-", a zero-width
-- space, a braille blank or a Hangul filler as the audit reason for a discount or a waiver.
--
-- THE FIX. One helper, adjustment_reason_is_meaningful(text), and one extra condition in each command where a new
-- reason is authored:
--   * ensure_visit_bill: a total that differs from the booked fee;
--   * record_adjusted_appointment_settlement: every call (it is only for a changed fee).
-- Both refuse with the EXISTING 'invalid_input' result, which every deployed application already handles. The bodies
-- are 0446's otherwise, guarded by md5 before and after the replace.
--
-- THE RULE. The helper removes the blank fillers U+2800, U+115F, U+1160, U+3164 and U+FFA0, then requires one character
-- that is a letter or a number (Unicode General_Category L or N), the same test the application makes. Every such
-- character is listed as an explicit code point range, generated from the Unicode data of the application's runtime
-- (Node 24, Unicode 17.0), and matched under the builtin pg_c_utf8 collation so the answer does not depend on the
-- database's ctype. The list is explicit because PostgreSQL 17 classifies with Unicode 15.1: [[:alpha:]] would refuse
-- the letters and numbers added in Unicode 16 and 17, which the application accepts, and [[:digit:]] is ASCII only
-- under pg_c_utf8. The list is fixed at Unicode 17.0; tests/migrations/adjustment-reason-meaningful-0523.test.ts
-- regenerates it and fails when the runtime's Unicode version moves. tests/db/adjustment-reason-meaningful-0523.db.test.ts
-- compares this helper with the application rule on every code point and expects no difference either way.
-- pg_c_utf8 is PostgreSQL 17's builtin C.UTF-8 collation; production runs PostgreSQL 17.6.1.121
-- (docs/production/migration-ledger.md, the apply record that names the production project), and the local image is
-- 17.6.1.131.
--
-- NO TABLE CONSTRAINT, NO BACKFILL. visit_bill_supersede (price reduction, refund restore) and the
-- preserve_settlement_fee_adjustment trigger (settlement correction) copy an existing row's reason into a new row. A
-- CHECK, even NOT VALID, checks every new row and would block a refund or a correction on a historical bill or
-- settlement that carries a weak reason. Existing rows are never rewritten.
--
-- SESSION CHECKOUT (Sam, 17 Dec 2026). The charge attempt gains two nullable columns, reference_amount_cents (the
-- booked pre-tax price the server resolved at prepare; the database cannot resolve it itself) and adjustment_reason.
-- A BEFORE INSERT trigger enforces, for a session payment: a price that differs from the booked price needs a reason
-- in words (23514 otherwise); an unchanged price keeps no reason; no reason without a booked price. Any other charge
-- carries neither. A BEFORE UPDATE trigger keeps both columns unchanged after insert. create_taxed_session_charge_
-- attempt gains a 16-argument form that writes them and returns 'adjustment_reason_required' before writing anything.
-- The internal_note audit line is unchanged. Existing rows stay NULL; nothing is backfilled.
--
-- DEPLOY-SKEW WINDOW. Until the application that passes the booked price is deployed, a session payment written
-- without one (the 14-argument command, kept unchanged here, or the older direct insert) is not checked: the database
-- cannot tell that its price changed. 0543 (held, separate approval) closes the window after that deploy: it requires
-- the booked price on new session payments and retires the 14-argument command.
--
-- ORDER: apply this BEFORE the application change ships
-- Nothing in the application depends on it: applied before or after, an application that sends a weak reason gets
-- the existing 'invalid_input' result, and the current application no longer sends one.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.ensure_visit_bill(uuid,uuid,integer,text,boolean)'::regprocedure) <> 'db1a3bcd341dc3dcca4daa47f414d297' then
    raise exception '0523: ensure_visit_bill is not the 0446 body; refusing' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.record_adjusted_appointment_settlement(uuid,uuid,text,integer,text,boolean,integer,integer,text)'::regprocedure) <> '4d6fc4d765982e0760e07c82db89171b' then
    raise exception '0523: record_adjusted_appointment_settlement is not the 0446 body; refusing' using errcode = 'check_violation';
  end if;
end;
$$;

create function public.adjustment_reason_is_meaningful(p_reason text) returns boolean
language sql immutable parallel safe set search_path = pg_catalog, pg_temp
as $$
  select translate(p_reason, U&'\2800\115F\1160\3164\FFA0', '') collate pg_catalog.pg_c_utf8 ~ (
    '[A-Za-z0-9' ||
    U&'\00AA\00B2-\00B3\00B5\00B9-\00BA\00BC-\00BE\00C0-\00D6\00D8-\00F6\00F8-\02C1\02C6-\02D1\02E0-\02E4' ||
    U&'\02EC\02EE\0370-\0374\0376-\0377\037A-\037D\037F\0386\0388-\038A\038C\038E-\03A1\03A3-\03F5' ||
    U&'\03F7-\0481\048A-\052F\0531-\0556\0559\0560-\0588\05D0-\05EA\05EF-\05F2\0620-\064A\0660-\0669' ||
    U&'\066E-\066F\0671-\06D3\06D5\06E5-\06E6\06EE-\06FC\06FF\0710\0712-\072F\074D-\07A5\07B1\07C0-\07EA' ||
    U&'\07F4-\07F5\07FA\0800-\0815\081A\0824\0828\0840-\0858\0860-\086A\0870-\0887\0889-\088F\08A0-\08C9' ||
    U&'\0904-\0939\093D\0950\0958-\0961\0966-\096F\0971-\0980\0985-\098C\098F-\0990\0993-\09A8\09AA-\09B0' ||
    U&'\09B2\09B6-\09B9\09BD\09CE\09DC-\09DD\09DF-\09E1\09E6-\09F1\09F4-\09F9\09FC\0A05-\0A0A\0A0F-\0A10' ||
    U&'\0A13-\0A28\0A2A-\0A30\0A32-\0A33\0A35-\0A36\0A38-\0A39\0A59-\0A5C\0A5E\0A66-\0A6F\0A72-\0A74' ||
    U&'\0A85-\0A8D\0A8F-\0A91\0A93-\0AA8\0AAA-\0AB0\0AB2-\0AB3\0AB5-\0AB9\0ABD\0AD0\0AE0-\0AE1\0AE6-\0AEF' ||
    U&'\0AF9\0B05-\0B0C\0B0F-\0B10\0B13-\0B28\0B2A-\0B30\0B32-\0B33\0B35-\0B39\0B3D\0B5C-\0B5D\0B5F-\0B61' ||
    U&'\0B66-\0B6F\0B71-\0B77\0B83\0B85-\0B8A\0B8E-\0B90\0B92-\0B95\0B99-\0B9A\0B9C\0B9E-\0B9F\0BA3-\0BA4' ||
    U&'\0BA8-\0BAA\0BAE-\0BB9\0BD0\0BE6-\0BF2\0C05-\0C0C\0C0E-\0C10\0C12-\0C28\0C2A-\0C39\0C3D\0C58-\0C5A' ||
    U&'\0C5C-\0C5D\0C60-\0C61\0C66-\0C6F\0C78-\0C7E\0C80\0C85-\0C8C\0C8E-\0C90\0C92-\0CA8\0CAA-\0CB3' ||
    U&'\0CB5-\0CB9\0CBD\0CDC-\0CDE\0CE0-\0CE1\0CE6-\0CEF\0CF1-\0CF2\0D04-\0D0C\0D0E-\0D10\0D12-\0D3A\0D3D' ||
    U&'\0D4E\0D54-\0D56\0D58-\0D61\0D66-\0D78\0D7A-\0D7F\0D85-\0D96\0D9A-\0DB1\0DB3-\0DBB\0DBD\0DC0-\0DC6' ||
    U&'\0DE6-\0DEF\0E01-\0E30\0E32-\0E33\0E40-\0E46\0E50-\0E59\0E81-\0E82\0E84\0E86-\0E8A\0E8C-\0EA3\0EA5' ||
    U&'\0EA7-\0EB0\0EB2-\0EB3\0EBD\0EC0-\0EC4\0EC6\0ED0-\0ED9\0EDC-\0EDF\0F00\0F20-\0F33\0F40-\0F47' ||
    U&'\0F49-\0F6C\0F88-\0F8C\1000-\102A\103F-\1049\1050-\1055\105A-\105D\1061\1065-\1066\106E-\1070' ||
    U&'\1075-\1081\108E\1090-\1099\10A0-\10C5\10C7\10CD\10D0-\10FA\10FC-\1248\124A-\124D\1250-\1256\1258' ||
    U&'\125A-\125D\1260-\1288\128A-\128D\1290-\12B0\12B2-\12B5\12B8-\12BE\12C0\12C2-\12C5\12C8-\12D6' ||
    U&'\12D8-\1310\1312-\1315\1318-\135A\1369-\137C\1380-\138F\13A0-\13F5\13F8-\13FD\1401-\166C\166F-\167F' ||
    U&'\1681-\169A\16A0-\16EA\16EE-\16F8\1700-\1711\171F-\1731\1740-\1751\1760-\176C\176E-\1770\1780-\17B3' ||
    U&'\17D7\17DC\17E0-\17E9\17F0-\17F9\1810-\1819\1820-\1878\1880-\1884\1887-\18A8\18AA\18B0-\18F5' ||
    U&'\1900-\191E\1946-\196D\1970-\1974\1980-\19AB\19B0-\19C9\19D0-\19DA\1A00-\1A16\1A20-\1A54\1A80-\1A89' ||
    U&'\1A90-\1A99\1AA7\1B05-\1B33\1B45-\1B4C\1B50-\1B59\1B83-\1BA0\1BAE-\1BE5\1C00-\1C23\1C40-\1C49' ||
    U&'\1C4D-\1C7D\1C80-\1C8A\1C90-\1CBA\1CBD-\1CBF\1CE9-\1CEC\1CEE-\1CF3\1CF5-\1CF6\1CFA\1D00-\1DBF' ||
    U&'\1E00-\1F15\1F18-\1F1D\1F20-\1F45\1F48-\1F4D\1F50-\1F57\1F59\1F5B\1F5D\1F5F-\1F7D\1F80-\1FB4' ||
    U&'\1FB6-\1FBC\1FBE\1FC2-\1FC4\1FC6-\1FCC\1FD0-\1FD3\1FD6-\1FDB\1FE0-\1FEC\1FF2-\1FF4\1FF6-\1FFC' ||
    U&'\2070-\2071\2074-\2079\207F-\2089\2090-\209C\2102\2107\210A-\2113\2115\2119-\211D\2124\2126\2128' ||
    U&'\212A-\212D\212F-\2139\213C-\213F\2145-\2149\214E\2150-\2189\2460-\249B\24EA-\24FF\2776-\2793' ||
    U&'\2C00-\2CE4\2CEB-\2CEE\2CF2-\2CF3\2CFD\2D00-\2D25\2D27\2D2D\2D30-\2D67\2D6F\2D80-\2D96\2DA0-\2DA6' ||
    U&'\2DA8-\2DAE\2DB0-\2DB6\2DB8-\2DBE\2DC0-\2DC6\2DC8-\2DCE\2DD0-\2DD6\2DD8-\2DDE\2E2F\3005-\3007' ||
    U&'\3021-\3029\3031-\3035\3038-\303C\3041-\3096\309D-\309F\30A1-\30FA\30FC-\30FF\3105-\312F\3131-\318E' ||
    U&'\3192-\3195\31A0-\31BF\31F0-\31FF\3220-\3229\3248-\324F\3251-\325F\3280-\3289\32B1-\32BF\3400-\4DBF' ||
    U&'\4E00-\A48C\A4D0-\A4FD\A500-\A60C\A610-\A62B\A640-\A66E\A67F-\A69D\A6A0-\A6EF\A717-\A71F\A722-\A788' ||
    U&'\A78B-\A7DC\A7F1-\A801\A803-\A805\A807-\A80A\A80C-\A822\A830-\A835\A840-\A873\A882-\A8B3\A8D0-\A8D9' ||
    U&'\A8F2-\A8F7\A8FB\A8FD-\A8FE\A900-\A925\A930-\A946\A960-\A97C\A984-\A9B2\A9CF-\A9D9\A9E0-\A9E4' ||
    U&'\A9E6-\A9FE\AA00-\AA28\AA40-\AA42\AA44-\AA4B\AA50-\AA59\AA60-\AA76\AA7A\AA7E-\AAAF\AAB1\AAB5-\AAB6' ||
    U&'\AAB9-\AABD\AAC0\AAC2\AADB-\AADD\AAE0-\AAEA\AAF2-\AAF4\AB01-\AB06\AB09-\AB0E\AB11-\AB16\AB20-\AB26' ||
    U&'\AB28-\AB2E\AB30-\AB5A\AB5C-\AB69\AB70-\ABE2\ABF0-\ABF9\AC00-\D7A3\D7B0-\D7C6\D7CB-\D7FB\F900-\FA6D' ||
    U&'\FA70-\FAD9\FB00-\FB06\FB13-\FB17\FB1D\FB1F-\FB28\FB2A-\FB36\FB38-\FB3C\FB3E\FB40-\FB41\FB43-\FB44' ||
    U&'\FB46-\FBB1\FBD3-\FD3D\FD50-\FD8F\FD92-\FDC7\FDF0-\FDFB\FE70-\FE74\FE76-\FEFC\FF10-\FF19\FF21-\FF3A' ||
    U&'\FF41-\FF5A\FF66-\FFBE\FFC2-\FFC7\FFCA-\FFCF\FFD2-\FFD7\FFDA-\FFDC\+010000-\+01000B\+01000D-\+010026' ||
    U&'\+010028-\+01003A\+01003C-\+01003D\+01003F-\+01004D\+010050-\+01005D\+010080-\+0100FA' ||
    U&'\+010107-\+010133\+010140-\+010178\+01018A-\+01018B\+010280-\+01029C\+0102A0-\+0102D0' ||
    U&'\+0102E1-\+0102FB\+010300-\+010323\+01032D-\+01034A\+010350-\+010375\+010380-\+01039D' ||
    U&'\+0103A0-\+0103C3\+0103C8-\+0103CF\+0103D1-\+0103D5\+010400-\+01049D\+0104A0-\+0104A9' ||
    U&'\+0104B0-\+0104D3\+0104D8-\+0104FB\+010500-\+010527\+010530-\+010563\+010570-\+01057A' ||
    U&'\+01057C-\+01058A\+01058C-\+010592\+010594-\+010595\+010597-\+0105A1\+0105A3-\+0105B1' ||
    U&'\+0105B3-\+0105B9\+0105BB-\+0105BC\+0105C0-\+0105F3\+010600-\+010736\+010740-\+010755' ||
    U&'\+010760-\+010767\+010780-\+010785\+010787-\+0107B0\+0107B2-\+0107BA\+010800-\+010805\+010808' ||
    U&'\+01080A-\+010835\+010837-\+010838\+01083C\+01083F-\+010855\+010858-\+010876\+010879-\+01089E' ||
    U&'\+0108A7-\+0108AF\+0108E0-\+0108F2\+0108F4-\+0108F5\+0108FB-\+01091B\+010920-\+010939' ||
    U&'\+010940-\+010959\+010980-\+0109B7\+0109BC-\+0109CF\+0109D2-\+010A00\+010A10-\+010A13' ||
    U&'\+010A15-\+010A17\+010A19-\+010A35\+010A40-\+010A48\+010A60-\+010A7E\+010A80-\+010A9F' ||
    U&'\+010AC0-\+010AC7\+010AC9-\+010AE4\+010AEB-\+010AEF\+010B00-\+010B35\+010B40-\+010B55' ||
    U&'\+010B58-\+010B72\+010B78-\+010B91\+010BA9-\+010BAF\+010C00-\+010C48\+010C80-\+010CB2' ||
    U&'\+010CC0-\+010CF2\+010CFA-\+010D23\+010D30-\+010D39\+010D40-\+010D65\+010D6F-\+010D85' ||
    U&'\+010E60-\+010E7E\+010E80-\+010EA9\+010EB0-\+010EB1\+010EC2-\+010EC7\+010F00-\+010F27' ||
    U&'\+010F30-\+010F45\+010F51-\+010F54\+010F70-\+010F81\+010FB0-\+010FCB\+010FE0-\+010FF6' ||
    U&'\+011003-\+011037\+011052-\+01106F\+011071-\+011072\+011075\+011083-\+0110AF\+0110D0-\+0110E8' ||
    U&'\+0110F0-\+0110F9\+011103-\+011126\+011136-\+01113F\+011144\+011147\+011150-\+011172\+011176' ||
    U&'\+011183-\+0111B2\+0111C1-\+0111C4\+0111D0-\+0111DA\+0111DC\+0111E1-\+0111F4\+011200-\+011211' ||
    U&'\+011213-\+01122B\+01123F-\+011240\+011280-\+011286\+011288\+01128A-\+01128D\+01128F-\+01129D' ||
    U&'\+01129F-\+0112A8\+0112B0-\+0112DE\+0112F0-\+0112F9\+011305-\+01130C\+01130F-\+011310' ||
    U&'\+011313-\+011328\+01132A-\+011330\+011332-\+011333\+011335-\+011339\+01133D\+011350' ||
    U&'\+01135D-\+011361\+011380-\+011389\+01138B\+01138E\+011390-\+0113B5\+0113B7\+0113D1\+0113D3' ||
    U&'\+011400-\+011434\+011447-\+01144A\+011450-\+011459\+01145F-\+011461\+011480-\+0114AF' ||
    U&'\+0114C4-\+0114C5\+0114C7\+0114D0-\+0114D9\+011580-\+0115AE\+0115D8-\+0115DB\+011600-\+01162F' ||
    U&'\+011644\+011650-\+011659\+011680-\+0116AA\+0116B8\+0116C0-\+0116C9\+0116D0-\+0116E3' ||
    U&'\+011700-\+01171A\+011730-\+01173B\+011740-\+011746\+011800-\+01182B\+0118A0-\+0118F2' ||
    U&'\+0118FF-\+011906\+011909\+01190C-\+011913\+011915-\+011916\+011918-\+01192F\+01193F\+011941' ||
    U&'\+011950-\+011959\+0119A0-\+0119A7\+0119AA-\+0119D0\+0119E1\+0119E3\+011A00\+011A0B-\+011A32\+011A3A' ||
    U&'\+011A50\+011A5C-\+011A89\+011A9D\+011AB0-\+011AF8\+011BC0-\+011BE0\+011BF0-\+011BF9' ||
    U&'\+011C00-\+011C08\+011C0A-\+011C2E\+011C40\+011C50-\+011C6C\+011C72-\+011C8F\+011D00-\+011D06' ||
    U&'\+011D08-\+011D09\+011D0B-\+011D30\+011D46\+011D50-\+011D59\+011D60-\+011D65\+011D67-\+011D68' ||
    U&'\+011D6A-\+011D89\+011D98\+011DA0-\+011DA9\+011DB0-\+011DDB\+011DE0-\+011DE9\+011EE0-\+011EF2' ||
    U&'\+011F02\+011F04-\+011F10\+011F12-\+011F33\+011F50-\+011F59\+011FB0\+011FC0-\+011FD4' ||
    U&'\+012000-\+012399\+012400-\+01246E\+012480-\+012543\+012F90-\+012FF0\+013000-\+01342F' ||
    U&'\+013441-\+013446\+013460-\+0143FA\+014400-\+014646\+016100-\+01611D\+016130-\+016139' ||
    U&'\+016800-\+016A38\+016A40-\+016A5E\+016A60-\+016A69\+016A70-\+016ABE\+016AC0-\+016AC9' ||
    U&'\+016AD0-\+016AED\+016B00-\+016B2F\+016B40-\+016B43\+016B50-\+016B59\+016B5B-\+016B61' ||
    U&'\+016B63-\+016B77\+016B7D-\+016B8F\+016D40-\+016D6C\+016D70-\+016D79\+016E40-\+016E96' ||
    U&'\+016EA0-\+016EB8\+016EBB-\+016ED3\+016F00-\+016F4A\+016F50\+016F93-\+016F9F\+016FE0-\+016FE1' ||
    U&'\+016FE3\+016FF2-\+016FF6\+017000-\+018CD5\+018CFF-\+018D1E\+018D80-\+018DF2\+01AFF0-\+01AFF3' ||
    U&'\+01AFF5-\+01AFFB\+01AFFD-\+01AFFE\+01B000-\+01B122\+01B132\+01B150-\+01B152\+01B155' ||
    U&'\+01B164-\+01B167\+01B170-\+01B2FB\+01BC00-\+01BC6A\+01BC70-\+01BC7C\+01BC80-\+01BC88' ||
    U&'\+01BC90-\+01BC99\+01CCF0-\+01CCF9\+01D2C0-\+01D2D3\+01D2E0-\+01D2F3\+01D360-\+01D378' ||
    U&'\+01D400-\+01D454\+01D456-\+01D49C\+01D49E-\+01D49F\+01D4A2\+01D4A5-\+01D4A6\+01D4A9-\+01D4AC' ||
    U&'\+01D4AE-\+01D4B9\+01D4BB\+01D4BD-\+01D4C3\+01D4C5-\+01D505\+01D507-\+01D50A\+01D50D-\+01D514' ||
    U&'\+01D516-\+01D51C\+01D51E-\+01D539\+01D53B-\+01D53E\+01D540-\+01D544\+01D546\+01D54A-\+01D550' ||
    U&'\+01D552-\+01D6A5\+01D6A8-\+01D6C0\+01D6C2-\+01D6DA\+01D6DC-\+01D6FA\+01D6FC-\+01D714' ||
    U&'\+01D716-\+01D734\+01D736-\+01D74E\+01D750-\+01D76E\+01D770-\+01D788\+01D78A-\+01D7A8' ||
    U&'\+01D7AA-\+01D7C2\+01D7C4-\+01D7CB\+01D7CE-\+01D7FF\+01DF00-\+01DF1E\+01DF25-\+01DF2A' ||
    U&'\+01E030-\+01E06D\+01E100-\+01E12C\+01E137-\+01E13D\+01E140-\+01E149\+01E14E\+01E290-\+01E2AD' ||
    U&'\+01E2C0-\+01E2EB\+01E2F0-\+01E2F9\+01E4D0-\+01E4EB\+01E4F0-\+01E4F9\+01E5D0-\+01E5ED' ||
    U&'\+01E5F0-\+01E5FA\+01E6C0-\+01E6DE\+01E6E0-\+01E6E2\+01E6E4-\+01E6E5\+01E6E7-\+01E6ED' ||
    U&'\+01E6F0-\+01E6F4\+01E6FE-\+01E6FF\+01E7E0-\+01E7E6\+01E7E8-\+01E7EB\+01E7ED-\+01E7EE' ||
    U&'\+01E7F0-\+01E7FE\+01E800-\+01E8C4\+01E8C7-\+01E8CF\+01E900-\+01E943\+01E94B\+01E950-\+01E959' ||
    U&'\+01EC71-\+01ECAB\+01ECAD-\+01ECAF\+01ECB1-\+01ECB4\+01ED01-\+01ED2D\+01ED2F-\+01ED3D' ||
    U&'\+01EE00-\+01EE03\+01EE05-\+01EE1F\+01EE21-\+01EE22\+01EE24\+01EE27\+01EE29-\+01EE32' ||
    U&'\+01EE34-\+01EE37\+01EE39\+01EE3B\+01EE42\+01EE47\+01EE49\+01EE4B\+01EE4D-\+01EE4F\+01EE51-\+01EE52' ||
    U&'\+01EE54\+01EE57\+01EE59\+01EE5B\+01EE5D\+01EE5F\+01EE61-\+01EE62\+01EE64\+01EE67-\+01EE6A' ||
    U&'\+01EE6C-\+01EE72\+01EE74-\+01EE77\+01EE79-\+01EE7C\+01EE7E\+01EE80-\+01EE89\+01EE8B-\+01EE9B' ||
    U&'\+01EEA1-\+01EEA3\+01EEA5-\+01EEA9\+01EEAB-\+01EEBB\+01F100-\+01F10C\+01FBF0-\+01FBF9' ||
    U&'\+020000-\+02A6DF\+02A700-\+02B81D\+02B820-\+02CEAD\+02CEB0-\+02EBE0\+02EBF0-\+02EE5D' ||
    U&'\+02F800-\+02FA1D\+030000-\+03134A\+031350-\+033479' ||
    ']')
$$;

revoke all privileges on function public.adjustment_reason_is_meaningful(text) from public;
revoke all privileges on function public.adjustment_reason_is_meaningful(text) from anon;
revoke all privileges on function public.adjustment_reason_is_meaningful(text) from authenticated;
revoke all privileges on function public.adjustment_reason_is_meaningful(text) from service_role;

create or replace function public.ensure_visit_bill(
  p_studio_id uuid, p_appointment_id uuid, p_final_cents integer, p_fee_adjustment_reason text, p_livemode boolean
) returns table (result text, bill_id uuid, total_cents integer, currency text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_status text;
  v_quote integer;
  v_total integer;
  v_ccy text;
  v_reason text := nullif(btrim(p_fee_adjustment_reason), '');
  v_new uuid;
  v_live public.visit_bills%rowtype;
  v_tax record;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::integer, null::text; return;
  end if;
  if p_appointment_id is null or (p_final_cents is not null and p_final_cents not between 0 and 200000)
     or (v_reason is not null and length(v_reason) > 200) then
    return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
  end if;
  if not public.platform_rollout_enabled_for('split_payments', p_studio_id) then
    return query select 'split_payments_off'::text, null::uuid, null::integer, null::text; return;
  end if;
  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::integer, null::text; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  select * into v_live from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null;
  if found then
    return query select 'exists'::text, v_live.id, v_live.total_cents, v_live.currency; return;
  end if;
  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id for share;
  if v_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::integer, null::text; return;
  end if;
  if exists (select 1 from public.appointment_settlements s where s.studio_id = p_studio_id and s.appointment_id = p_appointment_id and s.superseded_at is null) then
    return query select 'already_settled'::text, null::uuid, null::integer, null::text; return;
  end if;
  if public.appointment_has_live_card_money(p_studio_id, p_appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, null::integer, null::text; return;
  end if;
  if exists (
    select 1 from public.payment_charge_attempts a
      left join public.sessions s on s.id = a.session_id and s.studio_id = a.studio_id
     where a.studio_id = p_studio_id and a.charge_reason = 'session_payment' and a.status = 'ready' and a.visit_bill_id is null
       and coalesce(a.appointment_id, s.appointment_id) = p_appointment_id
  ) then
    return query select 'card_attempt_prepared'::text, null::uuid, null::integer, null::text; return;
  end if;
  v_quote := public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id);
  if v_quote is null then
    return query select 'price_missing'::text, null::uuid, null::integer, null::text; return;
  end if;
  v_total := coalesce(p_final_cents, v_quote);
  if v_total is distinct from v_quote then
    if v_reason is null or not public.adjustment_reason_is_meaningful(v_reason) or v_quote not between 1 and 200000 then
      return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
    end if;
  elsif v_reason is not null then
    v_reason := null;
  end if;
  select j.payment_currency into v_ccy from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id for share;
  if not found then
    return query select 'payment_jurisdiction_missing'::text, null::uuid, null::integer, null::text; return;
  end if;
  -- v_total is the pre-tax subtotal: the quote, or the owner's adjusted price. Split card and cash portions pay the
  -- bill's taxed total, so they carry no tax of their own.
  select * into v_tax from public.studio_sale_tax(p_studio_id, p_appointment_id, v_total);
  if v_tax.result = 'timezone_missing' then
    return query select 'tax_timezone_missing'::text, null::uuid, null::integer, null::text; return;
  end if;
  if v_tax.result not in ('off', 'assessed') then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::text; return;
  end if;
  if v_total + coalesce(v_tax.tax_cents, 0) > 200000 then
    return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
  end if;
  insert into public.visit_bills as b (studio_id, appointment_id, currency, total_cents, reference_fee_cents, fee_adjustment_reason, created_by_practitioner_id,
                                       tax_settings_id, tax_date, subtotal_cents, tax_cents)
  values (p_studio_id, p_appointment_id, v_ccy, v_total + coalesce(v_tax.tax_cents, 0), case when v_total is distinct from v_quote then v_quote end, v_reason, actor,
          v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents)
  returning b.id into v_new;
  if v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'visit_bill', v_new, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            v_total, v_tax.tax_cents);
  end if;
  return query select 'created'::text, v_new, v_total + coalesce(v_tax.tax_cents, 0), v_ccy;
end;
$$;

create or replace function public.record_adjusted_appointment_settlement(
  p_studio_id uuid, p_appointment_id uuid, p_method text, p_amount_cents integer,
  p_note text, p_livemode boolean, p_reference_fee_cents integer,
  p_final_fee_cents integer, p_fee_adjustment_reason text
) returns table (result text, settlement_id uuid, recorded_at timestamptz)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  actor uuid;
  visit_status text;
  baseline integer;
  reason text := nullif(btrim(p_fee_adjustment_reason), '');
  internal_note text := nullif(btrim(p_note), '');
  existing public.appointment_settlements%rowtype;
  v_tax record;
  v_id uuid;
  v_at timestamptz;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_appointment_id is null or p_method is null
     or p_method not in ('paid_cash','paid_e_transfer','paid_other_external','still_owes','waived')
     or p_reference_fee_cents is null or p_reference_fee_cents not between 1 and 200000
     or p_final_fee_cents is null or p_final_fee_cents not between 0 and 200000
     or p_reference_fee_cents = p_final_fee_cents
     or reason is null or not public.adjustment_reason_is_meaningful(reason) or length(reason) > 200 or length(internal_note) > 500
     or p_amount_cents is null or p_amount_cents not between 1 and 200000
     or (p_method = 'waived' and p_amount_cents <> coalesce(nullif(p_final_fee_cents, 0), p_reference_fee_cents)) then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz;
    return;
  end if;
  select a.status into visit_status from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  select a.status into visit_status from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id for share;
  if visit_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::timestamptz;
    return;
  end if;
  select * into existing from public.appointment_settlements s
   where s.studio_id = p_studio_id and s.appointment_id = p_appointment_id and s.superseded_at is null;
  if found then
    return query select 'already_settled'::text, existing.id, existing.recorded_at;
    return;
  end if;
  if public.appointment_has_live_card_money(p_studio_id, p_appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, null::timestamptz;
    return;
  end if;
  baseline := public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id);
  if baseline is distinct from p_reference_fee_cents then
    return query select 'fee_changed'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_method <> 'waived' then
    select * into v_tax from public.studio_sale_tax_from_collected(p_studio_id, p_appointment_id, p_amount_cents);
    if v_tax.result = 'timezone_missing' then
      return query select 'tax_timezone_missing'::text, null::uuid, null::timestamptz;
      return;
    end if;
    if v_tax.result not in ('off', 'assessed') then
      return query select 'tax_unavailable'::text, null::uuid, null::timestamptz;
      return;
    end if;
    -- 0381's checks against the agreed fee, on the pre-tax part of the amount: it is the agreed fee that is taxed.
    if coalesce(v_tax.subtotal_cents, p_amount_cents) > p_final_fee_cents
       or (p_method = 'still_owes' and coalesce(v_tax.subtotal_cents, p_amount_cents) <> p_final_fee_cents) then
      return query select 'invalid_input'::text, null::uuid, null::timestamptz;
      return;
    end if;
  else
    select * into v_tax from (values ('off'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text))
      as x (result, tax_settings_id, tax_date, service_id, subtotal_cents, tax_cents, studio_tax_id, label, rate_milli_pct, pricing_mode);
  end if;
  perform public.retire_ready_card_attempts(p_studio_id, p_appointment_id, actor);
  insert into public.appointment_settlements as s (
    studio_id, appointment_id, method, amount_cents, quoted_amount_cents,
    recorded_by_practitioner_id, note, reference_fee_cents, fee_adjustment_reason,
    tax_settings_id, tax_date, subtotal_cents, tax_cents
  ) values (
    p_studio_id, p_appointment_id, p_method, p_amount_cents, p_final_fee_cents,
    actor, internal_note, baseline, reason,
    v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents
  ) returning s.id, s.recorded_at into v_id, v_at;
  if p_method <> 'waived' and v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'settlement', v_id, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            v_tax.subtotal_cents, v_tax.tax_cents);
  end if;
  return query select 'recorded'::text, v_id, v_at;
end;
$$;

-- Both signatures are unchanged, so `create or replace` keeps their ACLs; restated so this file states the final posture.
revoke all privileges on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) to authenticated;
grant execute on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text) to authenticated;

-- Session checkout (Sam, 17 Dec 2026): a dedicated adjustment reason, with the booked price the server resolved, on the
-- charge attempt. The internal_note audit line is unchanged.
alter table public.payment_charge_attempts
  add column reference_amount_cents integer,
  add column adjustment_reason text;

create function public.payment_charge_attempts_adjustment_reason_guard() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if new.charge_reason is distinct from 'session_payment' then
    if new.reference_amount_cents is not null or new.adjustment_reason is not null then
      raise exception 'Only a session payment carries a booked price and an adjustment reason' using errcode = '23514';
    end if;
    return new;
  end if;
  new.adjustment_reason := nullif(btrim(new.adjustment_reason), '');
  if new.reference_amount_cents is null then
    if new.adjustment_reason is not null then
      raise exception 'An adjustment reason needs the booked price it adjusts' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.reference_amount_cents not between 1 and 200000 then
    raise exception 'The booked price is out of range' using errcode = '23514';
  end if;
  if coalesce(new.subtotal_cents, new.amount_cents) = new.reference_amount_cents then
    new.adjustment_reason := null;
  elsif new.adjustment_reason is null or length(new.adjustment_reason) > 200
        or not public.adjustment_reason_is_meaningful(new.adjustment_reason) then
    raise exception 'A changed price needs a reason in words' using errcode = '23514';
  end if;
  return new;
end;
$$;

create function public.payment_charge_attempts_adjustment_reason_immutable() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if new.reference_amount_cents is distinct from old.reference_amount_cents
     or new.adjustment_reason is distinct from old.adjustment_reason then
    raise exception 'The booked price and adjustment reason of a charge attempt never change' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all privileges on function public.payment_charge_attempts_adjustment_reason_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_charge_attempts_adjustment_reason_immutable() from public, anon, authenticated, service_role;

create trigger payment_charge_attempts_adjustment_reason_guard_trg before insert on public.payment_charge_attempts
  for each row execute function public.payment_charge_attempts_adjustment_reason_guard();
create trigger payment_charge_attempts_adjustment_reason_immutable_trg
  before update of reference_amount_cents, adjustment_reason on public.payment_charge_attempts
  for each row execute function public.payment_charge_attempts_adjustment_reason_immutable();

-- The 0460 command with two more arguments. A changed price with a weak or missing reason returns
-- 'adjustment_reason_required' before anything is written; an unchanged price keeps no reason. The 14-argument 0460
-- command is kept unchanged for an application that predates this one; 0543 retires it.
create function public.create_taxed_session_charge_attempt(
  p_studio_id uuid, p_client_id uuid, p_appointment_id uuid, p_session_id uuid, p_practitioner_id uuid,
  p_subtotal_cents integer, p_currency text, p_client_payment_method_id uuid, p_card_authorization_signature_id uuid,
  p_stripe_account_id text, p_stripe_customer_id text, p_stripe_payment_method_id text, p_stripe_livemode boolean,
  p_internal_note text, p_reference_amount_cents integer, p_adjustment_reason text
) returns table (result text, attempt_id uuid, subtotal_cents integer, tax_cents integer, amount_cents integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_tax record;
  v_total integer;
  v_id uuid;
  v_bill uuid;
  v_owed integer;
  v_reason text := nullif(btrim(p_adjustment_reason), '');
begin
  if p_studio_id is null or p_appointment_id is null or p_subtotal_cents is null or p_subtotal_cents < 1 or p_subtotal_cents > 200000 then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  if p_reference_amount_cents is not null and p_reference_amount_cents not between 1 and 200000 then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  if p_reference_amount_cents is distinct from p_subtotal_cents then
    if p_reference_amount_cents is not null and (v_reason is null or length(v_reason) > 200 or not public.adjustment_reason_is_meaningful(v_reason))
       or p_reference_amount_cents is null and v_reason is not null then
      return query select 'adjustment_reason_required'::text, null::uuid, null::integer, null::integer, null::integer; return;
    end if;
  else
    v_reason := null;
  end if;
  if not exists (select 1 from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id) then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  if exists (select 1 from public.visit_bills b
              where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null) then
    return query select 'visit_billed'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  select coalesce(t.subtotal_cents, t.amount_cents) into v_owed from public.appointment_settlements t
   where t.studio_id = p_studio_id and t.appointment_id = p_appointment_id and t.superseded_at is null and t.method = 'still_owes';
  if v_owed is not null and p_subtotal_cents > v_owed then
    return query select 'exceeds_owed_balance'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  select * into v_tax from public.studio_sale_tax(p_studio_id, p_appointment_id, p_subtotal_cents);
  if v_tax.result = 'timezone_missing' then
    return query select 'tax_timezone_missing'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  if v_tax.result not in ('off', 'assessed') then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  v_total := p_subtotal_cents + coalesce(v_tax.tax_cents, 0);
  if v_total > 200000 then
    return query select 'amount_too_large'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  insert into public.payment_charge_attempts as a (
    studio_id, charge_reason, client_id, appointment_id, session_id, created_by_practitioner_id, amount_cents, currency, status,
    client_payment_method_id, card_authorization_signature_id, stripe_account_id, stripe_customer_id, stripe_payment_method_id,
    stripe_livemode, internal_note, tax_settings_id, tax_date, subtotal_cents, tax_cents, reference_amount_cents, adjustment_reason
  ) values (
    p_studio_id, 'session_payment', p_client_id, p_appointment_id, p_session_id, p_practitioner_id, v_total, p_currency, 'ready',
    p_client_payment_method_id, p_card_authorization_signature_id, p_stripe_account_id, p_stripe_customer_id, p_stripe_payment_method_id,
    p_stripe_livemode, p_internal_note, v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents, p_reference_amount_cents, v_reason
  ) returning a.id, a.visit_bill_id into v_id, v_bill;
  if v_bill is not null then
    raise exception 'create_taxed_session_charge_attempt: a billed visit takes its card payment against the bill' using errcode = '23514';
  end if;
  if v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'charge_attempt', v_id, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            p_subtotal_cents, v_tax.tax_cents);
  end if;
  return query select 'created'::text, v_id, v_tax.subtotal_cents, v_tax.tax_cents, v_total;
end;
$$;

revoke all privileges on function public.create_taxed_session_charge_attempt(uuid, uuid, uuid, uuid, uuid, integer, text, uuid, uuid, text, text, text, boolean, text, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.create_taxed_session_charge_attempt(uuid, uuid, uuid, uuid, uuid, integer, text, uuid, uuid, text, text, text, boolean, text, integer, text)
  to service_role;

comment on function public.adjustment_reason_is_meaningful(text) is
  '0523 (QA-P23-01). True when the reason, without the blank fillers U+2800, U+115F, U+1160, U+3164 and U+FFA0, has a letter or a number (Unicode 17.0 General_Category L or N, listed as explicit ranges). Called only by ensure_visit_bill, record_adjusted_appointment_settlement, create_taxed_session_charge_attempt and the charge attempt reason guard. Granted to nobody.';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.ensure_visit_bill(uuid,uuid,integer,text,boolean)'::regprocedure) <> 'fe9d4dafa818ac5fc44ebca89f2092aa'
     or (select md5(p.prosrc) from pg_proc p where p.oid = 'public.record_adjusted_appointment_settlement(uuid,uuid,text,integer,text,boolean,integer,integer,text)'::regprocedure) <> 'e722fa760f0f051b77192e961bad41bf' then
    raise exception '0523: a command body after replace is not the 0523 body' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.create_taxed_session_charge_attempt(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,boolean,text)'::regprocedure) <> '9ff9450dcf6baf572e80027845a022d8' then
    raise exception '0523: the 14-argument create_taxed_session_charge_attempt is not the 0460 body' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.create_taxed_session_charge_attempt(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,boolean,text,integer,text)'::regprocedure) <> '7670c6b31fa2e8081a5b8e6fcb0c43be' then
    raise exception '0523: the 16-argument create_taxed_session_charge_attempt is not the 0523 body' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
