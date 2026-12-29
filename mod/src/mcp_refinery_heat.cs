using System;

namespace Lila.OniMcp
{
    /// <summary>按本机 LiquidCooledRefinery 第一项产品的显热和分配系数估算整炉对冷却剂的加热。</summary>
    internal static class RefineryHeat
    {
        private static bool Finite(double v) => !double.IsInfinity(v) && !double.IsNaN(v);

        internal static double? Energy(double productKg, double specificHeat, double meltK, double outputK, double fraction)
        {
            if (!(productKg > 0 && specificHeat > 0 && meltK >= outputK && outputK > 0 && fraction >= 0) ||
                !Finite(productKg) || !Finite(specificHeat) || !Finite(meltK) || !Finite(outputK) || !Finite(fraction))
                return null;
            double heat = (meltK - outputK) * productKg * specificHeat * fraction;
            return Finite(heat) ? (double?)heat : null;
        }

        internal static double? Rise(double energyKDTU, double capacityKDTUPerK)
        {
            if (!(energyKDTU >= 0 && capacityKDTUPerK > 0) || !Finite(energyKDTU) || !Finite(capacityKDTUPerK))
                return null;
            double rise = energyKDTU / capacityKDTUPerK;
            return Finite(rise) ? (double?)rise : null;
        }
    }
}
