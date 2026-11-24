import { CustomerSegments } from "../components/CustomerSegments.js";
import { InventoryWarnings } from "../components/InventoryWarnings.js";
import { KpiCards } from "../components/KpiCards.js";
import { PromotionPerformance } from "../components/PromotionPerformance.js";
import { SalesTrend } from "../components/SalesTrend.js";

export function Overview() {
  return (
    <div className="overview">
      <KpiCards />
      <div className="row row-2">
        <SalesTrend />
        <PromotionPerformance />
      </div>
      <div className="row row-3">
        <InventoryWarnings />
        <CustomerSegments />
      </div>
    </div>
  );
}
