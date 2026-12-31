using System.Collections.Generic;

namespace Lila.OniMcp
{
    /// <summary>用原始等级及独立特质还原开局，避免把主职加成算两次。</summary>
    internal sealed class OpeningProfile
    {
        internal readonly string Interest, Attribute;
        internal readonly int Level;
        internal readonly string[] Traits;

        private OpeningProfile(string interest, string attribute, int level, string positive, string negative, bool swimming)
        {
            Interest = interest;
            Attribute = attribute;
            Level = level;
            var traits = new List<string> { "MinionBaseTrait", "Twinkletoes", "StrongArm" };
            if (interest != "Mining") traits.Add(positive);
            if (swimming) traits.Add("GrantSkill_Swimming");
            traits.Add("DiversLung");
            if (interest == "Mining") traits.Add(positive);
            traits.Add(negative);
            Traits = traits.ToArray();
        }

        internal static OpeningProfile[] Create(bool swimming) => new[] {
            new OpeningProfile("Building", "Construction", 7, "ConstructionUp", "ScaredyCat", swimming),
            new OpeningProfile("Research", "Learning", 9, "FastLearner", "ArtDown", swimming),
            new OpeningProfile("Mining", "Digging", 7, "MoleHands", "CantResearch", swimming)
        };

        internal static bool RequiresConfirmation(int displayedCycle) => displayedCycle > 10;
    }
}
