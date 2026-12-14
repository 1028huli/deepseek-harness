---
kind: upgrade-guide
description: Company Web removes the Knowledge base, Website management and Procurement ERP panels from the DSH sidebar.
---

# Trade workspace panels

English | [中文](guide.zh.md)

## Change

The DSH sidebar no longer offers Knowledge base, Website management (SEO/GEO) or Procurement ERP. The dashboard assistant and operations dashboard no longer request documents in DSH. The standalone administration workspace retains its document library. The upgrade preserves stored documents, website data and inventory records.

## Migration

1. Stop Company Web. Remove any custom references to `dsh-seo-geo` or `dsh-procurement-erp` from your Web profile overlays.
2. Run `pnpm start` from the updated checkout with your existing `DSH_HOME`. This rebuilds Mail center and removes obsolete plugin registrations from the company Web profile.
3. Open [Company Web](http://127.0.0.1:23080/). Confirm the three entries are gone and that Business dashboard, Operations dashboard and Mail center still open.
