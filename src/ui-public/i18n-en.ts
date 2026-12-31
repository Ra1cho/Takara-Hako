// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 一般公開版の画面（index.template.html）の固定の文言の英語（DRAFT 8.3 7.9）。
 * English for the fixed text of the public edition UI (index.template.html) (DRAFT 8.3 7.9).
 * 鍵はテンプレートの data-i18n などの値。日本語はテンプレートの元の文言を使う（ここには持たない）。
 * Keys are the values of data-i18n etc. in the template. Japanese uses the original text in the template (not kept here).
 * data-i18n-html の値は、テンプレートと同じ装飾（<b>・<small>・<code>・span の class）だけを使う。
 * data-i18n-html values use only the same markup as the template (<b>, <small>, <code>, span classes).
 */
export const EN_TEMPLATE: Record<string, string> = {
  // 宝箱 Takara-Hako 1.0
  "page.01": "Takara-Hako 1.0",
  // 宝箱<small>Takara-Hako 1.0.1</small>
  "page.02": "Takara-Hako<small>1.0.1</small>",
  // 封印する・取り出すの切り替え
  "page.03": "Switch between Seal and Open",
  // 封印する
  "page.04": "Seal",
  // 取り出す
  "page.05": "Open",
  // 困ったとき
  "page.06": "Need help?",
  // 封印の状況を確認・送信の再開<small>送信の控えファイルを読み込みます</small>
  "helpmenu.01": "Check sealing status / resume sending<small>Load your send backup file</small>",
  // 承認を早める<small>確定が長く止まっているとき（予備のお金を使います）</small>
  "helpmenu.02": "Speed up confirmation<small>When finalizing has been stuck for a long time (uses the reserve funds)</small>",
  // 予備のお金を取り戻す<small>封印の完了後、残りをご自分のウォレットへ</small>
  "helpmenu.03": "Get your reserve funds back<small>After sealing is complete, send what is left to your own wallet</small>",
  // 作業の段階
  "page.07": "Progress",
  // 1. しまう中身を入れる
  "seal1.01": "1. Enter what to seal",
  // ビットコインのブロックチェーンに、暗号化してしまっておく中身を入れます。1,024 バイト（日本語で約 340 文字）までです。
  "seal1.02": "Enter what you want to keep, encrypted, on the Bitcoin blockchain. Up to 1,024 bytes (about 1,000 English characters).",
  // 中身（文章）
  "seal1.03": "Contents (text)",
  // （例）口座の暗証番号のヒント、パスワード、家族へのメモなど
  "seal1.04": "(e.g.) a hint for your PIN, a password, a note to your family",
  // ファイルをしまう場合は
  "seal1.05": "To seal a file,",
  // ファイルを選ぶ
  "seal1.06": "choose a file",
  // （1,024 バイトまで。選ぶと文章より優先します）
  "seal1.07": " (up to 1,024 bytes; it takes priority over the text)",
  // ファイル
  "sealfileinfo.01": "Sealing the file",
  // をしまいます。
  "sealfileinfo.02": ".",
  // 選択を解除
  "sealfileinfo.03": "Clear selection",
  // 取り出したときのファイル名（32 バイトまで、空欄でも可）
  "sealfileinfo.04": "File name when opened (up to 32 bytes; can be empty)",
  // どちらで封印しますか（後から変更できません）
  "seal1.08": "Where do you want to seal? (cannot be changed later)",
  // 本番（ビットコイン）
  "seal1.09": "Real (Bitcoin)",
  // 本物のビットコインで手数料を払います。
  "seal1.10": "You pay the fees with real bitcoin.",
  // お試し（テスト用ネットワーク）<span class="rec">初めての方におすすめ</span>
  "seal1.11": "Practice (test network)<span class=\"rec\">Recommended for first-timers</span>",
  // 無料のテスト用コインで、流れを練習できます。
  "seal1.12": "Practice the whole flow with free test coins.",
  // 本番かお試しかは 24 単語の 1 語目に記録されるため、24 単語を作った後は変えられません。
  "seal1.13": "Real or Practice is recorded in the first of the 24 words, so it cannot be changed after the 24 words are made.",
  // 費用の目安
  "seal1.14": "Estimated cost",
  // 書き込み回数
  "seal1.15": "Number of writes",
  // 手数料
  "seal1.16": "Fees",
  // 予備のお金
  "seal1.17": "Reserve funds",
  // 承認が遅れたときの保険。使わなければ最後に取り戻せます。
  "seal1.18": "Insurance in case confirmation is slow. If unused, you can get it back at the end.",
  // 実際の金額は、入金のときにその時点の相場から決まります。
  "seal1.19": "The actual amount is set from the market rate at the time of deposit.",
  // 詳しい設定（通常は不要）
  "seal1.20": "Advanced settings (usually not needed)",
  // 手数料率（sat/vB。空欄なら入金のときに自動で取得）
  "seal1.21": "Fee rate (sat/vB; if empty, it is fetched automatically at deposit time)",
  // 自動
  "seal1.22": "Auto",
  // 予備のお金の量（CPFP 保険）
  "seal1.23": "Amount of reserve funds (CPFP insurance)",
  // 標準
  "seal1.24": "Standard",
  // 多め
  "seal1.25": "More",
  // なし（承認を早める機能が使えません）
  "seal1.26": "None (speed up confirmation will not be available)",
  // ネットワーク（上の選択より優先）
  "seal1.27": "Network (overrides the choice above)",
  // 上の選択に従う（本番＝mainnet、お試し＝testnet4）
  "seal1.28": "Follow the choice above (Real = mainnet, Practice = testnet4)",
  // 接続先サーバー（Esplora。https:// の URL をカンマ区切りで複数可。空欄なら既定）
  "seal1.29": "Server (Esplora; one or more https:// URLs separated by commas; empty for default)",
  // 空欄なら既定
  "seal1.30": "Empty for default",
  // 既定の接続先も予備として使う
  "seal1.31": "Also use the default servers as fallback",
  // 次へ：24 単語を作る
  "seal1.32": "Next: make the 24 words",
  // 2. 24 単語を紙に書き留める
  "seal2.01": "2. Write the 24 words on paper",
  // この 24 単語が、中身を取り出すための<b>ただ一つの鍵</b>です。なくすと誰にも取り出せません。
  "wordsshow.01": "These 24 words are the <b>one and only key</b> to open the contents. If you lose them, nobody can open it.",
  // <span class="on">① 書き留める</span><span>② 確かめる</span>
  "wordsshow.02": "<span class=\"on\">① Write down</span><span>② Check</span>",
  // 人に見せない・写真を撮らない・パソコンやスマホに保存しない。一般の暗号資産ウォレットには入れないでください（入れても中身は見えません）。ほかのウォレットの単語を使い回すこともしない
  "wordsshow.03": "Do not show them to anyone, do not take photos, and do not save them on a computer or phone. Do not enter them in a regular cryptocurrency wallet (the contents will not appear there). Do not reuse words from another wallet either.",
  // 紙に印刷する
  "wordsshow.04": "Print on paper",
  // 書き留めました：確かめへ
  "wordsshow.05": "I wrote them down: go to check",
  // 印刷は自宅などのプリンターで。「PDF として保存」は選ばないでください。共有プリンター・コンビニ・クラウド印刷は使わないでください。
  "wordsshow.06": "Print on a printer at home or similar. Do not choose \"Save as PDF\". Do not use shared printers, convenience-store printers, or cloud printing.",
  // 書き写し間違いがないか、紙を見ながら 24 単語を入れて確かめます。
  "wordscheck.01": "Check for copying mistakes: look at your paper and enter the 24 words.",
  // <span class="ok">✓ 書き留める</span><span class="on">② 確かめる</span>
  "wordscheck.02": "<span class=\"ok\">✓ Write down</span><span class=\"on\">② Check</span>",
  // 単語をもう一度見る
  "wordscheck.03": "Show the words again",
  // 確かめる
  "wordscheck.04": "Check",
  // <span class="pill wait">お試し（テスト用ネットワーク）</span>
  "seal3.01": "<span class=\"pill wait\">Practice (test network)</span>",
  // <b>取引所から直接送らないでください。</b>取引所からの送金では、予備のお金を同じところへ返せない場合や、送金の状況をご自身で確かめられない場合があります。取引所にあるビットコ
  "fundexchangewarn.01": "<b>Do not send directly from an exchange.</b> When sending from an exchange, the reserve funds may not be returnable to the same place, and you may not be able to check the status of the payment yourself. Move bitcoin held on an exchange to your own wallet first, then send it.",
  // 送り先の QR コード
  "seal3.02": "QR code of the deposit address",
  // テスト用コインの入手方法
  "faucetguide.01": "How to get test coins",
  // 下の「配布サイト」のどれかを開きます（新しいタブで開きます）。
  "faucetguide.02": "Open one of the \"faucet sites\" below (it opens in a new tab).",
  // 上の送り先を貼り付けて、コインを請求します。多めにもらっても問題ありません。
  "faucetguide.03": "Paste the deposit address above and request coins. Getting more than needed is fine.",
  // この画面に戻って待ちます。届いて 1 回承認されると、自動で次に進みます。
  "faucetguide.04": "Come back to this screen and wait. Once the coins arrive and get 1 confirmation, it moves on automatically.",
  // 配布サイト
  "faucetguide.05": "Faucet sites",
  // 配布サイトは宝箱とは関係のない第三者が運営しています。止まっていることや、1 日の量に制限があることがあります。うまくいかないときは別のサイトを試してください。テスト用コインには価
  "faucetguide.06": "Faucet sites are run by third parties unrelated to Takara-Hako. They may be down or have daily limits. If one does not work, try another. Test coins have no value and cannot be bought or sold.",
  // 詳しい設定（使った手数料率）
  "seal3.03": "Advanced settings (fee rate used)",
  // 詳しい設定（手数料率）
  "seal3.04": "Advanced settings (fee rate)",
  // 手数料率（sat/vB。小数点以下 3 桁まで）
  "seal3.05": "Fee rate (sat/vB; up to 3 decimal places)",
  // 例：2
  "seal3.06": "e.g. 2",
  // この手数料率で金額を計算する
  "seal3.07": "Calculate the amount with this fee rate",
  // 空欄のまま押すと、もう一度相場の取得を試します。
  "seal3.08": "If you press it with the box empty, it tries to fetch the market rate again.",
  // ブロックチェーンに記録される（承認される）まで、平均 10 分ほどかかります（長いと 30 分以上）。<b>このページは開いたままにしてください。</b>承認されると自動で次に進み
  "fundwaitnote.01": "Being recorded on the blockchain (confirmed) takes about 10 minutes on average (sometimes 30 minutes or more). <b>Please keep this page open.</b> Once confirmed, it moves on automatically.",
  // 今すぐ確認する
  "seal3.09": "Check now",
  // 紙に印刷する
  "wordsagain.01": "Print on paper",
  // 印刷は自宅などのプリンターで。「PDF として保存」は選ばないでください。
  "wordsagain.02": "Print on a printer at home or similar. Do not choose \"Save as PDF\".",
  // 4. ブロックチェーンに書き込む
  "seal4.01": "4. Write to the blockchain",
  // 送信の控えを保存してください
  "seal4.02": "Save the send backup file",
  // 書き込みが途中で止まったときに、続きから再開するためのファイルです（<code>.thtxs.txt</code>）。中身の取り出しには使いません。封印が完了したら削除してかまいま
  "seal4.03": "This file lets you resume from where you left off if writing stops partway (<code>.thtxs.txt</code>). It is not used to open the contents. You may delete it after sealing is complete.",
  // 控えファイルを保存
  "seal4.04": "Save backup file",
  // 控えファイルを保存しました
  "seal4.05": "I have saved the backup file",
  // 書き込む内容
  "seal4.06": "What will be written",
  // 書き込み回数
  "seal4.07": "Number of writes",
  // 手数料
  "seal4.08": "Fees",
  // 予備のお金
  "seal4.09": "Reserve funds",
  // 書き込んだ内容は、後から消したり直したりできません。
  "seal4.10": "What you write cannot be deleted or changed later.",
  // 5. 書き込みの確定を待つ
  "seal5.01": "5. Wait for the writes to be finalized",
  // ここから先は、<b>このページを閉じても封印は進みます</b>。後で状況を見るには、「困ったとき」→「封印の状況を確認」で控えファイルを読み込みます。
  "seal5.02": "From here on, <b>sealing continues even if you close this page</b>. To check the status later, load your backup file from \"Need help?\" → \"Check sealing status\".",
  // 待っている間に、封印証明書（PDF）を保存できます。中身や 24 単語は載りません。
  "seal5.03": "While you wait, you can save the sealing certificate (PDF). It does not include the contents or the 24 words.",
  // 今すぐ確認する
  "seal5.04": "Check now",
  // 封印証明書（PDF）を保存
  "seal5.05": "Save sealing certificate (PDF)",
  // 記録の番号（Root TXID）
  "seal5.06": "Record ID (Root TXID)",
  // 6. 封印が完了しました
  "seal6.01": "6. Sealing is complete",
  // 中身はビットコインのブロックチェーンに確定しました。最後に、次のことを済ませましょう。
  "seal6.02": "The contents are now finalized on the Bitcoin blockchain. Finally, take care of the following.",
  // <b>封印証明書（PDF）を保存する</b><small>封印した日付や記録の場所が載った A4 1 枚の記録です。中身や 24 単語は載りません。</small>
  "seal6.03": "<b>Save the sealing certificate (PDF)</b><small>A one-page A4 record with the sealing date and where it is recorded. It does not include the contents or the 24 words.</small>",
  // 保存
  "seal6.04": "Save",
  // <b>取り出しの練習をする（強くおすすめ）</b><small>別のパソコンやブラウザでこのファイルを開き、「取り出す」で 24 単語だけで中身が出てくるか確かめます。約 5 分。
  "seal6.05": "<b>Practice opening (strongly recommended)</b><small>Open this file on another computer or browser and use \"Open\" to check that the contents come out with only the 24 words. About 5 minutes.</small>",
  // 練習する
  "seal6.06": "Practice",
  // 予備のお金を取り戻す（任意）
  "seal6.07": "Get your reserve funds back (optional)",
  // 使わなかった予備
  "seal6.08": "Return the unused reserve of",
  // を、ご自分のウォレットに戻します。手数料が少しかかります。
  "seal6.09": "to your own wallet. A small fee applies.",
  // 取り戻す
  "seal6.10": "Get it back",
  // 24 単語の紙を安全な場所へ
  "seal6.11": "Keep the paper with the 24 words in a safe place",
  // 金庫など、なくさず人に見られない場所に保管してください。送信の控えファイルは削除してかまいません。
  "seal6.12": "Store it where it will not be lost or seen by others, such as a safe. You may delete the send backup file.",
  // 24 単語を書いた紙を安全な場所に保管しました
  "seal6.13": "I have stored the paper with the 24 words in a safe place",
  // 終了する
  "seal6.14": "Finish",
  // 最初からやり直す
  "resetarea.01": "Start over",
  // 1. 24 単語を入れる
  "open1.01": "1. Enter the 24 words",
  // 封印したときに紙に書き留めた 24 単語を、順番どおりに入れてください。必要なのは 24 単語だけです。本番かお試しかも自動で判定します。
  "open1.02": "Enter the 24 words you wrote on paper when sealing, in order. Only the 24 words are needed. Real or Practice is detected automatically.",
  // 24 単語をまとめて貼り付けることもできます（1 つ目の欄に貼り付け）。
  "open1.03": "You can also paste all 24 words at once (paste into the first box).",
  // 詳しい設定（通常は不要）
  "open1.04": "Advanced settings (usually not needed)",
  // ネットワーク
  "open1.05": "Network",
  // 自動（すべて探す）
  "open1.06": "Auto (search all)",
  // 接続先サーバー（Esplora。指定するときはネットワークも選んでください）
  "open1.07": "Server (Esplora; if you set one, also choose the network)",
  // 空欄なら既定
  "open1.08": "Empty for default",
  // 既定の接続先も予備として使う
  "open1.09": "Also use the default servers as fallback",
  // 探す
  "open1.10": "Search",
  // 2. ブロックチェーンから探す
  "open2.01": "2. Search the blockchain",
  // 24 単語から記録の場所を計算し、ブロックチェーンを探しています。
  "open2.02": "Working out where the record is from the 24 words, and searching the blockchain.",
  // 調べた記録
  "open2.03": "Records checked",
  // 経過時間
  "open2.04": "Elapsed time",
  // 通常は数秒〜1 分で終わります。記録が非常に多い場合は途中で一度止まり、続けるか確認します。
  "open2.05": "This usually takes a few seconds to a minute. If there are very many records, it pauses once and asks whether to continue.",
  // 中止
  "recpagelimit.01": "Cancel",
  // さらに続ける
  "recpagelimit.02": "Keep searching",
  // 中止
  "reccancelarea.01": "Cancel",
  // 24 単語を入れ直す
  "recbackarea.01": "Enter the 24 words again",
  // 3. 中身を確認する
  "open3.01": "3. Check the contents",
  // ファイル名：
  "open3.02": "File name:",
  // 中身
  "open3.03": "Contents",
  // 復号した生データを保存
  "open3.04": "Save raw decrypted data",
  // ファイルとして保存
  "open3.05": "Save as file",
  // 終了する（画面から消す）
  "open3.06": "Finish (clear from screen)",
  // 表示した中身は、終了するとこの画面から消えます。
  "open3.07": "The contents shown are cleared from this screen when you finish.",
  // ← 元の画面に戻る
  "helpview.01": "← Back",
  // 封印の状況を確認・送信の再開
  "hvresume.01": "Check sealing status / resume sending",
  // 保存した送信の控えファイル（<code>.thtxs.txt</code>）を読み込むと、書き込みがどこまで届いているかを確かめ、止まっていれば続きを送ります。中身をもう一度暗号化
  "hvresume.02": "Load the send backup file you saved (<code>.thtxs.txt</code>) to check how far the writes have arrived, and send the rest if they stopped. The contents are never encrypted again.",
  // 送信の控えファイル
  "hvresume.03": "Send backup file",
  // 状況を確認する
  "hvresume.04": "Check status",
  // 承認を早める
  "hvcpfp.01": "Speed up confirmation",
  // 確定が長く止まっているときに、予備のお金から手数料を上乗せして、承認を早めます（記録の番号は変わりません）。24 単語と送信の控えファイルが必要です。
  "hvcpfp.02": "When finalizing has been stuck for a long time, this adds to the fee from the reserve funds to speed up confirmation (the record ID does not change). You need the 24 words and the send backup file.",
  // 24 単語（空白で区切って入力）
  "hvcpfp.03": "24 words (separated by spaces)",
  // 送信の控えファイル
  "hvcpfp.04": "Send backup file",
  // 詳しい設定（通常は不要）
  "hvcpfp.05": "Advanced settings (usually not needed)",
  // 目標の手数料率（sat/vB。空欄なら今の相場から自動）
  "hvcpfp.06": "Target fee rate (sat/vB; if empty, set automatically from the current market rate)",
  // 自動
  "hvcpfp.07": "Auto",
  // 必要な費用を調べる
  "hvcpfp.08": "Check the cost",
  // 承認を早める
  "hvcpfp.09": "Speed up confirmation",
  // 予備のお金を取り戻す
  "hvsweep.01": "Get your reserve funds back",
  // 封印の完了後、この宝箱の送り先に残っているお金（予備のお金など）を、ご自分のウォレットのアドレスへまとめて送ります。封印が完了した宝箱の中身には影響しません。封印の途中では使わないでください。
  "hvsweep.02": "After sealing is complete, this sends the money left at this vault's deposit address (such as the reserve funds) to an address in your own wallet. It does not affect the contents of a vault that finished sealing. Do not use it while sealing is unfinished.",
  // 24 単語（空白で区切って入力）
  "sweepwordsarea.01": "24 words (separated by spaces)",
  // いま封印した宝箱の 24 単語を使います（入力は不要です）。
  "sweepsessionnote.01": "The 24 words of the vault you just sealed are used (no need to enter them).",
  // 受け取るアドレス（ご自分のウォレット）
  "hvsweep.03": "Receiving address (your own wallet)",
  // 詳しい設定（通常は不要）
  "hvsweep.04": "Advanced settings (usually not needed)",
  // 手数料率（sat/vB。空欄なら今の相場から自動）
  "hvsweep.05": "Fee rate (sat/vB; if empty, set automatically from the current market rate)",
  // 自動
  "hvsweep.06": "Auto",
  // 内容を確認
  "hvsweep.07": "Review",
  // 送信の再開へ進む
  "sweepabandon.01": "Go to resume sending",
  // この宝箱の完成をあきらめて、お金を取り戻します（中身を取り出せなくなることがあります）
  "sweepabandon.02": "I give up finishing this vault and take the money back (it may become impossible to open)",
  // 受け取るアドレスと金額を確認しました（送ったら取り消せません）
  "hvsweep.08": "I have checked the receiving address and amount (cannot be undone once sent)",
  // 取り戻す
  "hvsweep.09": "Get it back",
  // 詳しい設定（ネットワーク・接続先）
  "helpview.02": "Advanced settings (network and server)",
  // ネットワーク
  "helpview.03": "Network",
  // 自動（控えファイル・24 単語から判定）
  "helpview.04": "Auto (detected from the backup file or 24 words)",
  // 接続先サーバー（Esplora。カンマ区切りで複数可）
  "helpview.05": "Server (Esplora; comma-separated for several)",
  // 空欄なら既定
  "helpview.06": "Empty for default",
  // 既定の接続先も予備として使う
  "helpview.07": "Also use the default servers as fallback",
};
