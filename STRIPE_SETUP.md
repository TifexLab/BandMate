# Stripe: postup zapnutia (platby kartou za lístky)

Kód je hotový, ale **vypnutý** (`CARD_CHECKOUT_ENABLED = false` v `src/lib/plans.ts`) a **netestovaný proti skutočnému Stripe**, lebo nemal kľúče. Postupuj v tomto poradí a **celé najprv v testovacom režime** (Test mode, kľúče `sk_test_…`).

## 1. Firebase
1. Projekt `bandmate-5e67a` prepni na plán **Blaze** (Firebase konzola → Upgrade). Bez neho sa funkcie nedajú nasadiť.
2. Služba na e-maily: účet na [resend.com](https://resend.com), pridať a overiť odosielaciu doménu (napr. `bandmate.shop`), vytvoriť API kľúč. Odosielateľ je v `functions/src/index.ts` (`MAIL_FROM`, predvolene `BandMate <tickets@bandmate.shop>`).

## 2. Stripe (Test mode)
1. **Connect → Get started** → platforma/marketplace, typ účtov **Express**.
2. **Developers → Webhooks → Add endpoint**, adresa funkcie `stripeWebhook` (po nasadení ju ukáže Firebase, tvar `https://europe-west1-bandmate-5e67a.cloudfunctions.net/stripeWebhook`). Vyber udalosti: `checkout.session.completed` a `account.updated`. Vytvor **dva** endpointy s rovnakou adresou: jeden pre „Events from: Your account" a jeden pre „Events from: Connected accounts" (kvôli `account.updated` z účtov kapiel).
3. Skopíruj **Signing secret** (`whsec_…`) každého endpointu. (Ak sú dva rôzne, pozri poznámku dole.)

## 3. Tajné kľúče (nikdy do kódu ani do chatu)
Z Google Cloud Shell (`shell.cloud.google.com`, ten istý účet ako Firebase):
```
git clone https://github.com/TifexLab/BandMate.git && cd BandMate
npm --prefix functions install
npx firebase-tools functions:secrets:set STRIPE_SECRET_KEY --project bandmate-5e67a
npx firebase-tools functions:secrets:set STRIPE_WEBHOOK_SECRET --project bandmate-5e67a
npx firebase-tools functions:secrets:set RESEND_API_KEY --project bandmate-5e67a
```
Pri každom príkaze ťa požiada o hodnotu; vlož ju tam (nezobrazí sa).

## 4. Nasadenie
```
npx firebase-tools deploy --only functions,firestore:rules --project bandmate-5e67a
```
Potom pridaj adresu `stripeWebhook` do Stripe (krok 2.2).

## 5. Test (stále Test mode)
1. Ako admin kapely: Nastavenia → **Platby kartou** → Zapnúť (až keď prepneš `CARD_CHECKOUT_ENABLED` na `true`, commit, deploy). Vo formulári Stripe použi testovacie údaje (IBAN `SK3112000000198742637541`, ostatné ľubovoľné).
2. Pri lístku zapni „Karta (Stripe)" a otvor jeho odkaz → **Zaplatiť kartou** → testovacia karta `4242 4242 4242 4242`, ľubovoľný dátum a CVC.
3. Skontroluj: príde e-mail s PDF (každý lístok vlastný QR), v lístku sú kódy ako zaplatené, v Tržbách je predaj, v Stripe je platba s poplatkom aplikácie.

## 6. Ostrý režim (Live)
Najprv nechaj **odpojiť všetky testovacie kapely** v appke (Nastavenia → Online platby → Odpojiť od Stripe), potom:
1. **Stripe účet aktivuj** (Live): firemné údaje, osoba, bankový účet platformy (sem idú tvoje poplatky). Bez toho Stripe ostré platby nepustí.
2. **Connect (Live):** Settings → Connect → vyplň profil platformy (popis: kapely predávajú lístky a merch, platforma neručí za tovar), zodpovednosť podľa Express, Express Dashboard (branding).
3. **Accounts v1 support:** v Live treba zapnúť rovnaký prepínač ako v teste (`dashboard.stripe.com/settings/developers/api-policies/feat_accounts_v1_support`, v Live režime), inak sa pripojený účet nevytvorí.
4. **Kľúč:** Developers → API keys (Live) → Secret key `sk_live_…` (nikam ho neposielaj).
5. **Webhooky v Live** (Workbench → Webhooks → Add destination), adresa `https://europe-west1-bandmate-5e67a.cloudfunctions.net/stripeWebhook`:
   - scope **Your account**, udalosť `checkout.session.completed`
   - scope **Connected accounts**, udalosť `account.updated`
   - skopíruj oba `whsec_…` (sú iné než v teste).
6. **Tajné kľúče a nasadenie** (Cloud Shell):
```
cd ~/BandMate && git pull
npx firebase-tools functions:secrets:set STRIPE_SECRET_KEY --project bandmate-5e67a        # vlož sk_live_…
npx firebase-tools functions:secrets:set STRIPE_WEBHOOK_SECRET --project bandmate-5e67a    # vlož whsec_LIVE1,whsec_LIVE2 (bez medzery)
npx firebase-tools deploy --only functions --project bandmate-5e67a
```
7. **Pripoj prvú kapelu naostro** (Nastavenia → Online platby → súhlas s podmienkami → Zapnúť) s reálnymi údajmi a IBAN-om.
8. **Skúšobná ostrá platba:** lístok za najmenej 0,50 €, zaplať reálnou kartou, skontroluj e-mail, predaj, sken QR; potom platbu vráť v Stripe dashboarde (Payments → Refund).

## Pred ostrým spustením skontroluj
- Podmienky online platieb nech skontroluje právnik (`pterms.*`).
- Poplatok 1,50 € je tvoj príjem: účtovníkovi daj vedieť (faktúrovanie, DPH).
- Stripe si za pripojené Express účty a výplaty účtuje platforme (teba) vlastné poplatky: pozri aktuálny Connect cenník a porovnaj s 1,50 €.
- Nie je postavené: vrátenie peňazí z appky, ochrana pred zneužitím (App Check).

## Poznámky
- Servisný poplatok pre kupujúceho (1,50 € za objednávku + poplatok Stripe ≈ 1,5 % + 0,25 €; kapela dostane celú cenu) je v `src/lib/fees.ts` a `functions/src/fees.ts` (musia byť rovnaké; test to kontroluje).
- Ak by dva webhooky mali rôzne `whsec_`, treba funkcii povedať, že môže overiť oba (zatiaľ sa počíta s jedným). Najjednoduchšie je nastaviť jeden endpoint a v Stripe zapnúť „Listen to events on Connected accounts".
- Ešte nepostavené: vrátenie peňazí cez Stripe, platby kartou za merch, ochrana pred zneužitím (App Check), upozornenie na novú správu pre admina e-mailom.
