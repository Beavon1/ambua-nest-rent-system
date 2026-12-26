# Ambua Nest Realty — Update Summary (2026-12-26)

## Files Modified / Created

### Modified Files
| File | Description |
|------|-------------|
| `src/lib/marketplace/unit-categories.ts` | Added `5BR` category; updated labels to "X Bedroom" format; added `FEED_FILTER_CATEGORIES` array for the filter bar |
| `src/lib/marketplace/constants.ts` | Updated `UNIT_TYPE_LABELS` labels; expanded `FEED_UNIT_TYPES` to include `3br_plus` |
| `src/lib/marketplace/server.ts` | Added `CATEGORY_SEARCH_KEYWORDS` map and title/description keyword matching so listings like "3-Bedroom Own Compound at Marura" match both "3 Bedroom" and "Own Compound" filters |
| `src/lib/marketplace/move-in-services.ts` | Added verified Cleaning partner seed (`movein-eld-cleaning-verified`); updated seed schema to include `phone` and `verified` fields |
| `src/components/marketplace/HouseFeed.tsx` | Replaced type-based filter chips with category-based chips (All, Bedsitter, 1–5 Bedroom, Own Compound, Commercial Shop); sends `category` query param; added commitment fee notice in inquiry sheet; added rating badges + modal on listing cards |
| `src/components/marketplace/MoveInServices.tsx` | Replaced empty-state with data-driven partners array + localStorage fallback + seed data; added rating badges + modal on partner cards; added JSON import helper in admin view; kept no-commission disclosure and separated partner contacts from agency desk line |
| `www-site/houses/index.html` | Updated filter bar to category-based chips; added Move-In & Setup section with seed data; added rating badges + modal for listings and partners; added commitment fee notice in inquiry sheet |

### New Files
| File | Description |
|------|-------------|
| `src/lib/marketplace/ratings.ts` | Rating/review helper module — localStorage + backend API persistence, duplicate-submission guard via phone hash |
| `src/components/marketplace/RatingModal.tsx` | Reusable `RatingModal` + `RatingBadge` components for listings and partners |
| `src/app/api/public/ratings/route.ts` | `GET/POST /api/public/ratings` — listing ratings endpoint with rate limiting and duplicate guard |
| `src/app/api/public/ratings/partners/route.ts` | `GET/POST /api/public/ratings/partners` — partner ratings endpoint |

---

## Data Schemas

### Listing Schema (public feed)
```typescript
interface PublicListing {
  id: string;
  listingCode: string;          // "ANR-ELD-001" … "ANR-ELD-999999"
  title: string;
  description: string;
  unitType: string;             // Legacy: "bedsitter"|"1br"|"2br"|"3br_plus"|"commercial_shop"
  unitCategory: string;         // Canonical: "BEDSITTER"|"STUDIO"|"1BR"|"2BR"|"3BR"|"4BR"|"5BR"|"OWN_COMPOUND"|"SHOP"|"OTHER"
  eldoretArea: string;          // e.g. "Marura", "Langas", "Pioneer"
  monthlyRentKes: number;
  depositKes: number;
  viewingFeeKes: number | null; // e.g. 2500 for ANR-ELD-001
  managedBy: "AGENT" | "LANDLORD";
  videoUrl: string;
  thumbnailUrl: string;
  availabilityStatus: "available" | "reserved" | "taken";
  agent: { id, name, agencyName, phone, whatsappPhone, ratingAvg, reviewCount, ... };
  // ... additional fields
}
```

### Move-In Partner Schema
```typescript
interface MoveInServiceItem {
  id: string;                   // e.g. "movein-eld-cleaning-verified"
  name: string;                 // e.g. "Eldoret Deep Clean Services"
  category: MoveInCategory;     // "MOVERS"|"CLEANING"|"GAS_WATER"|"PEST_CONTROL"|"WIFI_CCTV"
  phone: string;                // "0700000000" (partner's own line, separate from agency 0722712935)
  areaCoverage: string;         // e.g. "Langas, Pioneer, Kapsoya, Elgon View, Town/CBD, Racecourse"
  pricingNote: string;          // e.g. "Deep-clean package from KES 3,500 (bedsitter)"
  verified: boolean;            // true = appears in public directory
  active: boolean;              // true = visible; false = hidden by admin
}
```

### Rating Summary Schema
```typescript
interface RatingSummary {
  ratingAvg: number;            // 0.0–5.0 (only displayed when ratingCount > 0)
  ratingCount: number;          // 0 = "No ratings yet" (never fabricated)
  reviews: Array<{
    rating: number;             // 1–5
    comment: string;
    reviewerName: string;
    createdAt: string;          // ISO 8601
  }>;
}
```

### Rating Submission
```typescript
interface SubmitRatingInput {
  itemId: string;               // listingCode or partner id
  itemType: "listing" | "partner";
  rating: number;               // 1–5
  comment: string;
  reviewerName: string;
  phoneHash: string;            // djb2 hash of phone (never raw number stored)
  apiBase?: string;
}
```

---

## Filter Bar Categories

The houses filter bar now uses these categories (no single-room option):

| Chip Label | Canonical Value | Matches |
|------------|----------------|---------|
| All | (empty) | Everything |
| Bedsitter | `BEDSITTER` | `unitCategory = 'BEDSITTER'` or title/description contains "bedsitter" |
| 1 Bedroom | `1BR` | `unitCategory = '1BR'` |
| 2 Bedroom | `2BR` | `unitCategory = '2BR'` |
| 3 Bedroom | `3BR` | `unitCategory = '3BR'` or title/description contains "3 bedroom" |
| 4 Bedroom | `4BR` | `unitCategory = '4BR'` or title/description contains "4 bedroom" |
| 5 Bedroom | `5BR` | `unitCategory = '5BR'` or title/description contains "5 bedroom" |
| Own Compound | `OWN_COMPOUND` | `unitCategory = 'OWN_COMPOUND'` or title/description contains "own compound"/"compound"/"bungalow"/"standalone" |
| Commercial Shop | `SHOP` | `unitCategory = 'SHOP'` or title/description contains "shop"/"commercial"/"stall"/"duka" |

**Tag matching**: A listing like ANR-ELD-004 ("3-Bedroom Own Compound at Marura") with stored `unitCategory = '3BR'` will match both "3 Bedroom" (exact category match) and "Own Compound" (title/description keyword match containing "own compound").

---

## Build & Deploy Check

```
✅ TypeScript compilation — clean (0 errors)
✅ ESLint — clean (0 errors, 0 warnings)
✅ Next.js production build — successful
✅ GitHub Pages static site (www-site/houses/index.html) — updated
✅ Portal /houses route — dynamic, server-rendered
✅ API routes — GET/POST /api/public/ratings and /api/public/ratings/partners
```

### Deployment paths:
- **Portal** (`portal.ambuanestrealty.co.ke/houses`): Next.js server-rendered, uses the DB-backed API
- **GitHub Pages** (`www.ambuanestrealty.co.ke/houses/`): Static HTML with JS that calls the portal API (CORS-enabled), with localStorage fallback for offline/portal-down scenarios
