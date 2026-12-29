namespace Lila.OniMcp
{
    /// <summary>离线可测的火箭控制台世界规则，普通建筑继续遵从游戏原生规则。</summary>
    internal static class BuildingWorldCompatibilityRules
    {
        internal static bool IsCompatible(string prefabId, bool isModuleInterior) =>
            prefabId != "RocketControlStation" || isModuleInterior;
    }
}
