using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>Serializes the native endpoints of wire utility bridges for blueprint queries.</summary>
    internal static class WireBridgeBlueprint
    {
        internal static JObject Describe(string rule,
            int link1X, int link1Y, int link2X, int link2Y)
        {
            var result = new JObject
            {
                ["terminals"] = new JArray(
                    new JObject { ["x"] = link1X, ["y"] = link1Y },
                    new JObject { ["x"] = link2X, ["y"] = link2Y })
            };
            if (rule == "HighWattBridgeTile")
                result["rule"] = rule;
            return result;
        }
    }
}
