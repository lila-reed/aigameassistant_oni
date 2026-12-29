namespace Lila.OniMcp
{
    /// <summary>Returns a stable textual phase independently of enum formatting.</summary>
    internal static class McpElementPhase
    {
        internal static string Resolve(bool isGas, bool isLiquid, bool isSolid, bool isVacuum)
        {
            if (isGas) return "gas";
            if (isLiquid) return "liquid";
            if (isSolid) return "solid";
            return isVacuum ? "vacuum" : "other";
        }
    }
}
