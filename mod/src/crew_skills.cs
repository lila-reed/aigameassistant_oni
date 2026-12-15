using System;
using System.Collections.Generic;
using System.Linq;
using Database;
using Klei.AI;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>读取复制人原生技能目录和资格，并通过游戏原生掌握方法学习技能。</summary>
    internal static class CrewSkills
    {
        private const string GROUP_ID = "crew_skills";
        private const int SKILL_POINT_COST = 1;
        private const string BLOCKED_ALREADY_MASTERED = "already_mastered";
        private const string BLOCKED_DEPRECATED = "deprecated";
        private const string BLOCKED_DLC = "dlc_unavailable";
        private const string BLOCKED_MODEL = "wrong_duplicant_model";
        private const string BLOCKED_SKILL_POINTS = "no_skill_points";
        private const string BLOCKED_PREREQUISITE = "missing_prerequisite";
        private const string BLOCKED_TRAIT = "disabled_by_trait";
        private const string BLOCKED_MORALE = "morale_insufficient";
        private const string BLOCKED_NATIVE = "native_restriction";

        /// <summary>返回技能目录和存活复制人的当前点数、士气、掌握状态及逐项学习资格。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "id");
            if (McpInput.Text(query, "group") != GROUP_ID) throw new ArgumentException("group must be " + GROUP_ID);
            int? filterId = query["id"] == null ? (int?)null : McpInput.Int(query, "id", 0, int.MaxValue);

            var skills = Db.Get().Skills.resources.Where(skill => skill != null).OrderBy(skill => skill.Id, StringComparer.Ordinal).ToArray();
            var catalog = new JArray(skills.Select(ToCatalogRecord));
            var items = new JArray();
            foreach (MinionIdentity identity in Components.LiveMinionIdentities.OrderBy(item => item == null ? int.MaxValue : item.GetComponent<KPrefabID>()?.InstanceID ?? int.MaxValue))
            {
                if (identity == null) continue;
                var prefab = identity.GetComponent<KPrefabID>();
                if (prefab == null || (filterId.HasValue && prefab.InstanceID != filterId.Value)) continue;
                var resume = identity.GetComponent<MinionResume>();
                if (resume == null) continue;
                items.Add(ToCrewRecord(identity, resume, skills));
            }
            if (filterId.HasValue && items.Count == 0) throw new ArgumentException("Live duplicant not found: " + filterId.Value);
            return new JObject { ["skills"] = catalog, ["total"] = items.Count, ["items"] = items };
        }

        /// <summary>校验所有原生学习条件后，只调用 MinionResume.MasterSkill 一次。</summary>
        internal static JObject Learn(JObject args)
        {
            McpInput.Only(args, "id", "skillId");
            int id = McpInput.Int(args, "id", 0, int.MaxValue);
            string skillId = McpInput.Text(args, "skillId");
            MinionIdentity identity = Find(id);
            MinionResume resume = identity.GetComponent<MinionResume>();
            if (resume == null) throw new InvalidOperationException("Duplicant skill resume unavailable");
            Skill skill = Db.Get().Skills.resources.FirstOrDefault(item => item != null && item.Id == skillId);
            if (skill == null) throw new ArgumentException("Unknown skill id: " + skillId);

            JObject eligibility = Eligibility(identity, resume, skill);
            var blockedBy = (JArray)eligibility["blockedBy"];
            if (!(bool)eligibility["learnable"])
                throw new InvalidOperationException("Skill cannot be learned: " + string.Join(", ", blockedBy.Select(item => (string)item)));

            resume.MasterSkill(skill.Id);
            if (!resume.HasMasteredSkill(skill.Id)) throw new InvalidOperationException("Native skill mastery did not persist");
            return new JObject
            {
                ["id"] = identity.GetComponent<KPrefabID>().InstanceID,
                ["skillId"] = skill.Id,
                ["skillName"] = skill.Name,
                ["learned"] = true,
                ["availableSkillPoints"] = resume.AvailableSkillpoints,
                ["masteredSkills"] = MasteredSkills(resume)
            };
        }

        /// <summary>按原生技能资源输出真实 ID、名称和直接前置技能。</summary>
        private static JObject ToCatalogRecord(Skill skill)
        {
            return new JObject
            {
                ["id"] = skill.Id,
                ["name"] = skill.Name,
                ["skillGroup"] = skill.skillGroup,
                ["prerequisites"] = new JArray(skill.priorSkills ?? new List<string>()),
                ["tier"] = skill.tier,
                ["skillPointCost"] = SKILL_POINT_COST,
                ["moraleCost"] = skill.GetMoraleExpectation(),
                ["deprecated"] = skill.deprecated,
                ["dlcAvailable"] = Game.IsCorrectDlcActiveForCurrentSave(skill)
            };
        }

        /// <summary>生成复制人技能摘要和每项技能的原生阻止原因。</summary>
        private static JObject ToCrewRecord(MinionIdentity identity, MinionResume resume, IEnumerable<Skill> skills)
        {
            AttributeInstance morale = Db.Get().Attributes.QualityOfLife.Lookup(resume);
            AttributeInstance expectation = Db.Get().Attributes.QualityOfLifeExpectation.Lookup(resume);
            var skillStates = new JArray(skills.Select(skill => Eligibility(identity, resume, skill)));
            return new JObject
            {
                ["id"] = identity.GetComponent<KPrefabID>().InstanceID,
                ["name"] = identity.GetProperName(),
                ["availableSkillPoints"] = resume.AvailableSkillpoints,
                ["morale"] = morale == null ? (JToken)JValue.CreateNull() : new JValue(morale.GetTotalValue()),
                ["moraleExpectation"] = expectation == null ? (JToken)JValue.CreateNull() : new JValue(expectation.GetTotalValue()),
                ["masteredSkills"] = MasteredSkills(resume),
                ["skills"] = skillStates
            };
        }

        /// <summary>复用游戏的技能条件检查，并显式列出学习动作拒绝的所有原因。</summary>
        private static JObject Eligibility(MinionIdentity identity, MinionResume resume, Skill skill)
        {
            bool mastered = resume.HasMasteredSkill(skill.Id);
            AttributeInstance morale = Db.Get().Attributes.QualityOfLife.Lookup(resume);
            AttributeInstance expectation = Db.Get().Attributes.QualityOfLifeExpectation.Lookup(resume);
            int moraleCost = skill.GetMoraleExpectation();
            float moraleRequired = (expectation == null ? 0f : expectation.GetTotalValue()) + moraleCost - (resume.HasSkillAptitude(skill) ? 1f : 0f);
            var blockedBy = new JArray();
            if (mastered) blockedBy.Add(BLOCKED_ALREADY_MASTERED);
            if (skill.deprecated) blockedBy.Add(BLOCKED_DEPRECATED);
            if (!Game.IsCorrectDlcActiveForCurrentSave(skill)) blockedBy.Add(BLOCKED_DLC);
            if (!MatchesDuplicantModel(identity, skill)) blockedBy.Add(BLOCKED_MODEL);

            MinionResume.SkillMasteryConditions[] conditions = resume.GetSkillMasteryConditions(skill.Id);
            if (Array.Exists(conditions, condition => condition == MinionResume.SkillMasteryConditions.NeedsSkillPoints)) blockedBy.Add(BLOCKED_SKILL_POINTS);
            if (Array.Exists(conditions, condition => condition == MinionResume.SkillMasteryConditions.MissingPreviousSkill)) blockedBy.Add(BLOCKED_PREREQUISITE);
            if (Array.Exists(conditions, condition => condition == MinionResume.SkillMasteryConditions.UnableToLearn)) blockedBy.Add(BLOCKED_TRAIT);
            if (!resume.BelowMoraleExpectation(skill)) blockedBy.Add(BLOCKED_MORALE);

            bool nativeCanMaster = resume.CanMasterSkill(conditions);
            if (!nativeCanMaster && blockedBy.Count == 0) blockedBy.Add(BLOCKED_NATIVE);
            return new JObject
            {
                ["id"] = skill.Id,
                ["name"] = skill.Name,
                ["prerequisites"] = new JArray(skill.priorSkills ?? new List<string>()),
                ["mastered"] = mastered,
                ["aptitude"] = resume.HasSkillAptitude(skill),
                ["skillPointCost"] = SKILL_POINT_COST,
                ["moraleCost"] = moraleCost,
                ["moraleRequired"] = moraleRequired,
                ["moraleShortfall"] = morale == null ? (JToken)JValue.CreateNull() : new JValue(Math.Max(0f, moraleRequired - morale.GetTotalValue())),
                ["learnable"] = !mastered && nativeCanMaster && blockedBy.Count == 0,
                ["blockedBy"] = blockedBy
            };
        }

        /// <summary>与技能界面的 SelectedMinionModel 检查一致。</summary>
        private static bool MatchesDuplicantModel(MinionIdentity identity, Skill skill)
        {
            if (string.IsNullOrEmpty(skill.requiredDuplicantModel)) return true;
            var personality = Db.Get().Personalities.Get(identity.personalityResourceId);
            return personality != null && personality.model.ToString() == skill.requiredDuplicantModel;
        }

        /// <summary>返回当前复制人已掌握技能 ID。</summary>
        private static JArray MasteredSkills(MinionResume resume)
        {
            return new JArray(resume.MasteryBySkillID.Where(pair => pair.Value).Select(pair => pair.Key).OrderBy(id => id, StringComparer.Ordinal));
        }

        /// <summary>仅查找存活复制人，防止对储存或已离开殖民地的复制人操作。</summary>
        private static MinionIdentity Find(int id)
        {
            foreach (MinionIdentity identity in Components.LiveMinionIdentities)
                if (identity != null && identity.GetComponent<KPrefabID>()?.InstanceID == id) return identity;
            throw new ArgumentException("Live duplicant not found: " + id);
        }
    }
}
