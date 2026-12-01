/**
 * Hone intake form questions, v1.
 *
 * These questions were drafted from standard contraindication categories used across
 * the electrolysis industry. They are NOT copied from any specific copyrighted form
 * including Dectro training materials or "Beyond Electrolysis Basics" by Sara N. Pazner.
 *
 * This list MUST be reviewed and approved by a licensed electrologist before being
 * used with real clients. Practitioners should treat this as a starting point and
 * modify questions to match their practice.
 *
 * For Hone-internal use: questions are editable via direct code change. A future
 * sprint will surface this as an admin UI.
 */

import { ELECTROLYSIS_ACKNOWLEDGEMENT } from "./acknowledgements";
import { INTAKE_CONSENT_RESPONSES } from "./consent-forms";

export type QuestionType =
  | "short_text"
  | "long_text"
  | "date"
  | "yes_no"
  | "single_select"
  | "multi_select"
  | "checkbox";

export type ConditionalRule = {
  // Show this question only when the named question equals one of these values.
  // For yes_no: "yes" or "no". For multi_select: the option's `value`.
  whenKey: string;
  whenEquals: ReadonlyArray<string>;
};

export type Option = { value: string; label: string };

export type Question = {
  key: string;
  type: QuestionType;
  label: string;
  helpText?: string;
  required?: boolean;
  options?: ReadonlyArray<Option>;
  // Optional follow-up text question shown when the parent triggers it.
  // Used for "If yes, tell us more" patterns. Stored under `${key}_notes`.
  followUpNotesPrompt?: string;
  // Show this question only when another question's value matches.
  conditional?: ConditionalRule;
};

export type Step = {
  id: number;
  shortLabel: string;
  title: string;
  description?: string;
  questions: ReadonlyArray<Question>;
};

const BODY_AREAS: ReadonlyArray<Option> = [
  { value: "face", label: "Face" },
  { value: "neck", label: "Neck" },
  { value: "chest", label: "Chest" },
  { value: "back", label: "Back" },
  { value: "underarms", label: "Underarms" },
  { value: "bikini", label: "Bikini" },
  { value: "legs", label: "Legs" },
  { value: "feet", label: "Feet" },
  { value: "other", label: "Other" },
];

const HAIR_DURATION: ReadonlyArray<Option> = [
  { value: "lt_6m", label: "Less than 6 months" },
  { value: "6_12m", label: "6 to 12 months" },
  { value: "1_3y", label: "1 to 3 years" },
  { value: "3_plus", label: "3+ years" },
  { value: "adolescence", label: "Since adolescence" },
];

// Sentinel value used by multi_select questions to express "none of the
// above" as an active choice rather than an empty selection. The wizard
// treats this value as exclusive: selecting it clears all other choices;
// selecting any other option clears this one.
export const NONE_VALUE = "__none__";

const REMOVAL_METHODS: ReadonlyArray<Option> = [
  { value: "shaving", label: "Shaving" },
  { value: "waxing", label: "Waxing" },
  { value: "threading", label: "Threading" },
  { value: "laser", label: "Laser" },
  { value: "depilatory", label: "Depilatory creams" },
  { value: "plucking", label: "Plucking" },
  { value: "other", label: "Other" },
  { value: NONE_VALUE, label: "I haven't tried any of these" },
];

const RECENCY: ReadonlyArray<Option> = [
  { value: "lt_week", label: "Within the last week" },
  { value: "lt_month", label: "Within the last month" },
  { value: "lt_3mo", label: "Within the last 3 months" },
  { value: "gt_3mo", label: "More than 3 months ago" },
];

const MEDS: ReadonlyArray<Option> = [
  { value: "blood_thinners", label: "Blood thinners (warfarin, daily aspirin, etc)" },
  { value: "accutane", label: "Accutane or isotretinoin (within the last 6 months)" },
  { value: "topical_retinoid", label: "Topical retinoids (Retin-A, tretinoin)" },
  { value: "antibiotics", label: "Antibiotics" },
  { value: "hormone_therapy", label: "Hormone therapy or HRT" },
  { value: "steroids", label: "Steroids (oral or topical near treatment area)" },
  { value: "immunosuppressants", label: "Immunosuppressants" },
  { value: "acne_meds", label: "Acne medications" },
  { value: NONE_VALUE, label: "I'm not taking any of these" },
];

// Note: the "Keloid scarring tendency" item was removed from this list when
// the Skin step's scarring_tendency question was relabeled to "Tendency to
// scar or keloid?" The single question now covers both signals.
const CONDITIONS: ReadonlyArray<Option> = [
  { value: "pregnancy", label: "Pregnancy or breastfeeding" },
  { value: "diabetes", label: "Diabetes" },
  { value: "thyroid", label: "Thyroid disorder (hyper or hypothyroid)" },
  { value: "pcos", label: "Polycystic ovarian syndrome (PCOS / PMOD)" },
  { value: "lupus_autoimmune", label: "Lupus or other autoimmune conditions" },
  { value: "epilepsy", label: "Epilepsy or seizure disorder" },
  { value: "heart", label: "Heart conditions" },
  { value: "pacemaker", label: "Pacemaker or implanted defibrillator" },
  { value: "metal_implants", label: "Metal implants, plates, or screws" },
  { value: "cancer", label: "Cancer (current or recent treatment)" },
  { value: "blood_borne", label: "HIV, hepatitis, or other blood-borne conditions" },
  { value: "skin_condition", label: "Eczema, psoriasis, or other skin conditions" },
  { value: "recent_surgery", label: "Recent surgery (within the last 6 months)" },
  { value: "other", label: "Other" },
  { value: NONE_VALUE, label: "None of these apply to me" },
];

// Diabetes / thyroid subtype answer sets.
//
// These are the CHILD questions of two `medical_conditions` options. The parent
// question and its option values are deliberately untouched: "diabetes" and
// "thyroid" mean exactly what they meant before, and every historical answer
// keeps its meaning. What is new is that a client who selects one is now asked
// which type, because "diabetes" alone was not clinically useful.
//
// The value tokens are the canonical enum; the labels are display only. Server
// validation admits ONLY these values (findInvalidChoiceAnswers), so the stored
// answer can never be free text.
//
// EVERY SET ENDS IN A TRUTHFUL CATCH-ALL, and that is the point.
//
// The first draft offered only the two named types each. Because the question is
// REQUIRED, that forced a client with gestational diabetes, or one who simply
// does not know which type they have: either to pick a type that is not theirs
// or to abandon the intake. A required field with no honest answer does not
// collect better data; it manufactures wrong data and makes the record less
// trustworthy than the generic "Diabetes" it replaced.
//
// So "Other / not sure" is a real, first-class answer here, distinct from every
// other state the review surface can show: it means the client WAS asked and
// answered honestly that they cannot narrow it further. That is not the same as
// "Not collected on this intake" (a record predating the question) or "Not
// applicable" (a client who never reported the condition), and
// lib/intake/review-answers.ts keeps the three apart.
//
// Still no free text, deliberately: these remain closed enums, so the stored
// value is always one the server validated. Nothing in Hone infers a type from
// medication, age, notes or any other answer.
const DIABETES_TYPES: ReadonlyArray<Option> = [
  { value: "type_1", label: "Type 1" },
  { value: "type_2", label: "Type 2" },
  { value: "gestational", label: "Gestational diabetes" },
  { value: "other_or_unsure", label: "Other / not sure" },
];

const THYROID_TYPES: ReadonlyArray<Option> = [
  { value: "hypothyroidism", label: "Hypothyroidism" },
  { value: "hyperthyroidism", label: "Hyperthyroidism" },
  { value: "other_or_unsure", label: "Other / not sure" },
];

const METAL_ALLERGY_TYPES: ReadonlyArray<Option> = [
  { value: "nickel", label: "Nickel" },
  { value: "stainless_steel", label: "Stainless steel" },
  { value: "gold", label: "Gold" },
  { value: "other", label: "Other (please specify below)" },
];

const SENSITIVITY: ReadonlyArray<Option> = [
  { value: "very", label: "Very sensitive" },
  { value: "somewhat", label: "Somewhat sensitive" },
  { value: "normal", label: "Normal" },
  { value: "not", label: "Not sensitive" },
];

// Fitzpatrick skin-typing answer scales. Each option's value is the
// score (0..4) the source form assigns to that answer; computed at
// review time by lib/intake/fitzpatrick.ts. Stored as a string so the
// existing single_select machinery and review label-resolver work
// without changes.
// Fitzpatrick eye-color options. Each value is the score that
// fitzpatrick.ts will use; scoring parses the value with parseInt
// (lenient: it stops at the first non-digit). "Hazel" is requested
// pilot feedback; it scores as 2 (medium) but keeps a unique value
// ("2h") so the single_select UI and the intake review label resolver
// can distinguish it from "Blue". parseInt("2h", 10) === 2.
const FITZ_EYE_COLOR: ReadonlyArray<Option> = [
  { value: "0", label: "Light blue, gray, or green" },
  { value: "1", label: "Blue, gray, or green" },
  { value: "2", label: "Blue" },
  { value: "2h", label: "Hazel" },
  { value: "3", label: "Dark brown" },
  { value: "4", label: "Brown or black" },
];

const FITZ_NATURAL_HAIR_COLOR: ReadonlyArray<Option> = [
  { value: "0", label: "Sandy red" },
  { value: "1", label: "Blond" },
  { value: "2", label: "Chestnut brown or dark blond" },
  { value: "3", label: "Dark brown" },
  { value: "4", label: "Black" },
];

const FITZ_SKIN_UNEXPOSED: ReadonlyArray<Option> = [
  { value: "0", label: "Reddish" },
  { value: "1", label: "Very pale" },
  { value: "2", label: "Pale with beige tint" },
  { value: "3", label: "Light brown" },
  { value: "4", label: "Dark brown" },
];

const FITZ_FRECKLES: ReadonlyArray<Option> = [
  { value: "0", label: "Many" },
  { value: "1", label: "Several" },
  { value: "2", label: "Few" },
  { value: "3", label: "Incidental" },
  { value: "4", label: "None" },
];

const FITZ_SUN_TOO_LONG: ReadonlyArray<Option> = [
  { value: "0", label: "Painful redness, blistering, or peeling" },
  { value: "1", label: "Burns followed by peeling" },
  { value: "2", label: "Burns, sometimes followed by peeling" },
  { value: "3", label: "Rarely burns" },
  { value: "4", label: "Never burns" },
];

const FITZ_TAN_DEGREE: ReadonlyArray<Option> = [
  { value: "0", label: "Hardly at all" },
  { value: "1", label: "Light tan" },
  { value: "2", label: "Moderate tan" },
  { value: "3", label: "Tans very easily" },
  { value: "4", label: "Turns dark brown" },
];

const FITZ_TAN_SPEED: ReadonlyArray<Option> = [
  { value: "0", label: "Hardly or not at all" },
  { value: "1", label: "Seldom" },
  { value: "2", label: "Sometimes" },
  { value: "3", label: "Often" },
  { value: "4", label: "Always" },
];

const FITZ_FACE_REACTION: ReadonlyArray<Option> = [
  { value: "0", label: "Very sensitive" },
  { value: "1", label: "Sensitive" },
  { value: "2", label: "Normal" },
  { value: "3", label: "Very resistant" },
  { value: "4", label: "Never had a problem" },
];

const FITZ_LAST_SUN: ReadonlyArray<Option> = [
  { value: "0", label: "More than 3 months ago" },
  { value: "1", label: "2 to 3 months ago" },
  { value: "2", label: "1 to 2 months ago" },
  { value: "3", label: "Less than 1 month ago" },
  { value: "4", label: "Less than 2 weeks ago" },
];

const FITZ_AREA_SUN: ReadonlyArray<Option> = [
  { value: "0", label: "Never" },
  { value: "1", label: "Hardly ever" },
  { value: "2", label: "Sometimes" },
  { value: "3", label: "Often" },
  { value: "4", label: "Always" },
];

// Hair colour + texture in the area to be treated (electrolysis context).
// Stored alongside the Fitzpatrick block; not synced to clients schema
// (no column for these today).
const HAIR_COLOR_IN_AREA: ReadonlyArray<Option> = [
  { value: "blond", label: "Blond" },
  { value: "light_brown", label: "Light brown" },
  { value: "brown", label: "Brown" },
  { value: "dark_brown", label: "Dark brown" },
  { value: "black", label: "Black" },
  { value: "grey", label: "Grey" },
  { value: "other", label: "Other / not sure" },
];

const HAIR_TEXTURE_IN_AREA: ReadonlyArray<Option> = [
  { value: "fine", label: "Fine" },
  { value: "medium", label: "Medium" },
  { value: "coarse", label: "Coarse" },
  { value: "not_sure", label: "Not sure" },
];

const SCARRING: ReadonlyArray<Option> = [
  { value: "easily", label: "Scars easily" },
  { value: "sometimes", label: "Sometimes" },
  { value: "rarely", label: "Rarely" },
  { value: "never", label: "Never" },
];

export const INTAKE_STEPS: ReadonlyArray<Step> = [
  {
    id: 1,
    shortLabel: "Personal",
    title: "Personal information",
    questions: [
      { key: "legal_name", type: "short_text", label: "Full legal name", required: true },
      { key: "preferred_name", type: "short_text", label: "Preferred name" },
      // Pronouns is its own field (was previously folded into "preferred
      // name"). Separating it lets the intake submit sync this answer
      // directly onto clients.pronouns, where the client profile reads it.
      { key: "pronouns", type: "short_text", label: "Pronouns", helpText: "she/her, he/him, they/them, etc." },
      { key: "date_of_birth", type: "date", label: "Date of birth", required: true },
      { key: "phone", type: "short_text", label: "Phone", required: true },
      { key: "email", type: "short_text", label: "Email", required: true },
      // Address required for insurance / legal reasons per Chloe. The
      // intake sync below populates clients.address (fill-only-if-null)
      // so the practitioner doesn't have to retype it.
      { key: "address", type: "long_text", label: "Address", required: true },
      {
        key: "emergency_contact_name",
        type: "short_text",
        label: "Emergency contact name",
        required: true,
      },
      {
        key: "emergency_contact_phone",
        type: "short_text",
        label: "Emergency contact phone",
        required: true,
      },
      { key: "referral_source", type: "short_text", label: "How did you hear about us?" },
    ],
  },
  {
    id: 2,
    shortLabel: "Goals",
    title: "Treatment goals and history",
    questions: [
      {
        key: "areas_of_concern",
        type: "multi_select",
        label: "Primary areas of concern",
        options: BODY_AREAS,
        required: true,
      },
      {
        key: "areas_of_concern_other_text",
        type: "short_text",
        label: "Tell us about the area you'd like treated",
        required: true,
        conditional: {
          whenKey: "areas_of_concern",
          whenEquals: ["other"],
        },
      },
      {
        key: "hair_growth_duration",
        type: "single_select",
        label: "How long has hair growth been a concern?",
        options: HAIR_DURATION,
        required: true,
      },
      {
        key: "had_electrolysis",
        type: "yes_no",
        label: "Have you had electrolysis before?",
        followUpNotesPrompt: "When and where? Any reactions?",
        required: true,
      },
      {
        key: "other_methods",
        type: "multi_select",
        label: "Have you tried other hair removal methods?",
        options: REMOVAL_METHODS,
        required: true,
      },
      {
        key: "most_recent_method",
        type: "short_text",
        label: "Which method is most recent?",
        conditional: {
          whenKey: "other_methods",
          whenEquals: [
            "shaving",
            "waxing",
            "threading",
            "laser",
            "depilatory",
            "plucking",
            "other",
          ],
        },
      },
      {
        key: "most_recent_method_recency",
        type: "single_select",
        label: "How recently?",
        options: RECENCY,
        conditional: {
          whenKey: "other_methods",
          whenEquals: [
            "shaving",
            "waxing",
            "threading",
            "laser",
            "depilatory",
            "plucking",
            "other",
          ],
        },
      },
      {
        key: "outcome_hoped",
        type: "long_text",
        label: "What outcome are you hoping for?",
      },
    ],
  },
  {
    id: 3,
    shortLabel: "Medical",
    title: "Medical history",
    description:
      "This section is about your safety. Be as specific as you can. Your electrologist will treat your answers as confidential.",
    questions: [
      {
        key: "taking_prescriptions",
        type: "yes_no",
        label: "Are you currently taking any prescription medications?",
        followUpNotesPrompt: "Please list them.",
        required: true,
      },
      {
        key: "medications_list",
        type: "multi_select",
        label: "Are you taking any of the following?",
        options: MEDS,
        required: true,
      },
      {
        key: "medical_conditions",
        type: "multi_select",
        label: "Do any of the following apply to you?",
        options: CONDITIONS,
        required: true,
      },
      // Diabetes / thyroid subtype. Same shape as the metal-implants and
      // recent-surgery follow-ups directly below: a child of ONE option of the
      // `medical_conditions` multi_select, shown only when that option is
      // selected. Placed immediately after the parent so the detail appears
      // where the client just answered.
      //
      // Labels are deliberately SELF-CONTAINED rather than the bare "Type" of
      // the original sketch. The practitioner review grid renders a question's
      // label without the parent question above it, so a lone "Type" reads as
      // nothing at all there: the same reason `active_cold_sore` was rewritten
      // from "Are you currently experiencing one?".
      {
        key: "diabetes_type",
        type: "single_select",
        label: "Which type of diabetes?",
        options: DIABETES_TYPES,
        required: true,
        conditional: {
          whenKey: "medical_conditions",
          whenEquals: ["diabetes"],
        },
      },
      {
        key: "thyroid_type",
        type: "single_select",
        label: "Which type of thyroid condition?",
        options: THYROID_TYPES,
        required: true,
        conditional: {
          whenKey: "medical_conditions",
          whenEquals: ["thyroid"],
        },
      },
      {
        key: "metal_implants_location",
        type: "long_text",
        label: "Where on your body are the metal implants, plates, or screws?",
        required: true,
        conditional: {
          whenKey: "medical_conditions",
          whenEquals: ["metal_implants"],
        },
      },
      {
        key: "recent_surgery_details",
        type: "long_text",
        label: "Where was the recent surgery and when?",
        required: true,
        conditional: {
          whenKey: "medical_conditions",
          whenEquals: ["recent_surgery"],
        },
      },
      {
        key: "medical_conditions_other_details",
        type: "long_text",
        label: "Tell us more about anything you marked 'Other' above.",
        required: true,
        conditional: {
          whenKey: "medical_conditions",
          whenEquals: ["other"],
        },
      },
      {
        key: "has_allergies",
        type: "yes_no",
        label: "Do you have any known allergies?",
        followUpNotesPrompt: "Please list them.",
        required: true,
      },
      {
        key: "requires_epipen",
        type: "yes_no",
        label: "Do you require an EpiPen?",
        helpText: "If yes, please bring it to your appointment.",
        required: true,
        conditional: { whenKey: "has_allergies", whenEquals: ["yes"] },
      },
      {
        key: "metal_allergy",
        type: "yes_no",
        label: "Do you have a metal allergy?",
        required: true,
      },
      {
        key: "metal_allergy_types",
        type: "multi_select",
        label: "Which metal are you allergic to?",
        options: METAL_ALLERGY_TYPES,
        required: true,
        conditional: { whenKey: "metal_allergy", whenEquals: ["yes"] },
      },
      {
        key: "metal_allergy_other_text",
        type: "short_text",
        label: "If other, please describe",
        required: true,
        conditional: {
          whenKey: "metal_allergy_types",
          whenEquals: ["other"],
        },
      },
      { key: "latex_allergy", type: "yes_no", label: "Latex allergy?", required: true },
      {
        key: "anesthetic_allergy",
        type: "yes_no",
        label: "Topical anesthetic allergies?",
        required: true,
      },
    ],
  },
  {
    id: 4,
    shortLabel: "Skin",
    title: "Skin and treatment area",
    description:
      "First, a few questions about your skin and treatment area. The Fitzpatrick questions further down help your electrologist understand which settings and modalities may be appropriate for your skin.",
    questions: [
      {
        key: "skin_sensitivity",
        type: "single_select",
        label: "Skin sensitivity",
        options: SENSITIVITY,
        required: true,
      },
      {
        key: "scarring_tendency",
        type: "single_select",
        label: "Tendency to scar or keloid",
        options: SCARRING,
        required: true,
      },
      {
        key: "recent_sun",
        type: "yes_no",
        // Label clarified to flag the cases that actually affect
        // treatment safety (burns, tans, peeling skin) rather than
        // generic "any sun exposure". Stored key is unchanged so
        // older intakes still display the same answer.
        label:
          "Recent intense sun exposure, sunburn, or tanning (within the last 2 weeks)?",
        required: true,
      },
      {
        key: "recent_self_tanner",
        type: "yes_no",
        label: "Recent self-tanner use (within the last 2 weeks)?",
        required: true,
      },
      {
        key: "regular_spf_use",
        type: "yes_no",
        label: "Do you regularly wear SPF on the treatment area?",
        followUpNotesPrompt: "Any details?",
        required: true,
      },
      {
        key: "cold_sore_tendency",
        type: "yes_no",
        label: "Cold sore tendency in treatment area (face or lip)?",
        required: true,
      },
      {
        key: "active_cold_sore",
        type: "yes_no",
        // Label rewritten to be self-contained for the practitioner
        // review surface (which renders this label without the parent
        // question right above it). "Are you currently experiencing
        // one?" was ambiguous when read alone.
        label: "Are you currently experiencing an active cold sore?",
        required: true,
        conditional: { whenKey: "cold_sore_tendency", whenEquals: ["yes"] },
      },
      {
        key: "skin_sensitizing_products",
        type: "yes_no",
        label: "Recent use of skin-sensitizing products near treatment area?",
        helpText:
          "Examples: AHA, BHA, retinoids, prescription acne medications.",
        followUpNotesPrompt: "Which products?",
        required: true,
      },
      {
        key: "current_skin_issues",
        type: "yes_no",
        label: "Any current skin issues in the treatment area (acne, irritation, cuts)?",
        followUpNotesPrompt: "Describe.",
        required: true,
      },

      // Fitzpatrick skin typing (10 scored questions). Each answer's
      // value is the score (0..4); review-time scoring is in
      // lib/intake/fitzpatrick.ts. Self-reported intake estimate; not a
      // clinical diagnosis. Added to this step (vs a new step) because
      // client_intake_forms.current_step has a CHECK between 1 and 5;
      // adding a 6th step would need a migration we do not need here.
      {
        key: "fitz_eye_color",
        type: "single_select",
        label: "What is the colour of your eyes?",
        options: FITZ_EYE_COLOR,
        required: true,
      },
      {
        key: "fitz_natural_hair_color",
        type: "single_select",
        label: "What is the natural colour of your hair?",
        options: FITZ_NATURAL_HAIR_COLOR,
        required: true,
      },
      {
        key: "fitz_skin_color_unexposed",
        type: "single_select",
        label: "What is the colour of your skin in areas not exposed to the sun?",
        options: FITZ_SKIN_UNEXPOSED,
        required: true,
      },
      {
        key: "fitz_freckles_unexposed",
        type: "single_select",
        label: "Do you have freckles in areas not exposed to the sun?",
        options: FITZ_FRECKLES,
        required: true,
      },
      {
        key: "fitz_sun_too_long",
        type: "single_select",
        label: "What happens when you stay in the sun too long?",
        options: FITZ_SUN_TOO_LONG,
        required: true,
      },
      {
        key: "fitz_tan_degree",
        type: "single_select",
        label: "To what degree do you tan?",
        options: FITZ_TAN_DEGREE,
        required: true,
      },
      {
        key: "fitz_tan_speed",
        type: "single_select",
        label: "Do you tan within several hours after sun exposure?",
        options: FITZ_TAN_SPEED,
        required: true,
      },
      {
        key: "fitz_face_sun_reaction",
        type: "single_select",
        label: "How does your face react to the sun?",
        options: FITZ_FACE_REACTION,
        required: true,
      },
      {
        key: "fitz_last_sun_exposure",
        type: "single_select",
        label: "When did you last expose your body to the sun or a sun bed?",
        options: FITZ_LAST_SUN,
        required: true,
      },
      {
        key: "fitz_area_sun_exposure",
        type: "single_select",
        label: "Did you expose the area you want treated to the sun?",
        options: FITZ_AREA_SUN,
        required: true,
      },

      // Hair characteristics in the treatment area (electrolysis
      // context). Required: both inform consult/treatment planning.
      // Stored in client_intake_forms.responses only; no clients.*
      // schema column for these today.
      {
        key: "hair_color_in_treatment_area",
        type: "single_select",
        label: "Hair colour in the area you want treated",
        options: HAIR_COLOR_IN_AREA,
        required: true,
      },
      {
        key: "hair_texture_in_treatment_area",
        type: "single_select",
        label: "Hair texture in the area you want treated",
        options: HAIR_TEXTURE_IN_AREA,
        required: true,
      },
    ],
  },
  {
    id: 5,
    shortLabel: "Confirm",
    title: "Acknowledgments",
    description:
      "These confirmations help your electrologist trust the information they're working with. They are not a consent form. Treatment-specific consent happens with your electrologist in person.",
    questions: [
      // RETIRED: the versioned electrolysis acknowledgement (#518) used to sit
      // here, first on this step. It was a temporary stand-in for the studio's
      // own consent documents, and #529 replaced it with the real thing: the
      // studio's live treatment/photo consent forms, completed after this step.
      // It is no longer collected, so it is no longer a question.
      //
      // Removing it from this list removes it from ALL_QUESTION_KEYS, which is
      // what stops the public sanitizer admitting it and what stops
      // findMissingRequiredAnswers demanding it. Historical answers are
      // untouched and still readable; see lib/intake/acknowledgements.ts, which
      // is now a READ-ONLY legacy contract.
      {
        key: "ack_not_a_substitute",
        type: "checkbox",
        label:
          "I understand this intake is not a substitute for an in-person consultation with my electrologist.",
        required: true,
      },
      {
        key: "ack_accurate",
        type: "checkbox",
        label: "I confirm the above information is accurate to the best of my knowledge.",
        required: true,
      },
      {
        key: "ack_understands_risk",
        type: "checkbox",
        label:
          "I understand that incomplete or inaccurate information may affect my treatment safety.",
        required: true,
      },
      {
        key: "ack_will_update",
        type: "checkbox",
        label:
          "I will inform my electrologist if any of the above information changes between sessions.",
        required: true,
      },
    ],
  },
];

export const TOTAL_STEPS = INTAKE_STEPS.length;

export function stepById(id: number, steps: ReadonlyArray<Step> = INTAKE_STEPS): Step | undefined {
  return steps.find((s) => s.id === id);
}

// Pure key -> question / label resolvers, used by the practitioner-side
// intake review surfaces (e.g. derived review flags in
// lib/intake/review-flags.ts). Walk INTAKE_STEPS; fall back to the raw key /
// value for older intakes whose keys/options were since renamed. No I/O.
export function getQuestionByKey(key: string, steps: ReadonlyArray<Step> = INTAKE_STEPS): Question | undefined {
  for (const step of steps) {
    const q = step.questions.find((qq) => qq.key === key);
    if (q) return q;
  }
  return undefined;
}

export function getQuestionLabel(key: string, steps: ReadonlyArray<Step> = INTAKE_STEPS): string {
  return getQuestionByKey(key, steps)?.label ?? key;
}

export function getOptionLabel(key: string, value: string, steps: ReadonlyArray<Step> = INTAKE_STEPS): string {
  const opt = getQuestionByKey(key, steps)?.options?.find((o) => o.value === value);
  return opt?.label ?? value;
}

// Quick lookup of all question keys, used by save/submit to validate payload keys.
export const ALL_QUESTION_KEYS: ReadonlyArray<string> = INTAKE_STEPS.flatMap(
  (s) => s.questions.flatMap((q) => [q.key, `${q.key}_notes`]),
);

// Whether a conditional question is "live" for a given response map. Pure
// function; same predicate the wizard's visibleQuestions filter uses
// client-side. Server-side required-validation uses this so a question
// whose parent answer isn't satisfied is NOT considered missing.
export function isConditionalSatisfied(
  responses: Record<string, unknown>,
  conditional: ConditionalRule | undefined,
): boolean {
  if (!conditional) return true;
  const parent = responses[conditional.whenKey];
  const allowed = conditional.whenEquals;
  if (Array.isArray(parent)) {
    return parent.some(
      (v): v is string => typeof v === "string" && allowed.includes(v),
    );
  }
  if (typeof parent === "string") {
    return allowed.includes(parent);
  }
  return false;
}

// A saved answer on a hidden parent cannot make a descendant applicable.
export function isQuestionVisible(
  question: Question,
  responses: Record<string, unknown>,
  steps: ReadonlyArray<Step> = INTAKE_STEPS,
): boolean {
  if (!question.conditional) return true;
  const seen = new Set<string>();
  let current = question;
  while (current.conditional) {
    if (seen.has(current.key) || !isConditionalSatisfied(responses, current.conditional)) return false;
    seen.add(current.key);
    const parent = getQuestionByKey(current.conditional.whenKey, steps);
    if (!parent) return false;
    current = parent;
  }
  return true;
}

// Returns true when the given answer value satisfies the question's
// required predicate. Mirrors the wizard's client-side validateStep
// rules: multi_select needs a non-empty array, checkbox needs `true`,
// everything else needs a non-empty trimmed string.
//
// Exported so every surface that asks "is this answered?" asks the SAME
// function. Before the practitioner-assisted work this was private and the
// public wizard re-derived it inline, which is precisely the drift this
// module exists to prevent.
export function isAnswerProvided(
  q: Question,
  value: unknown,
): boolean {
  if (q.type === "multi_select") {
    return Array.isArray(value) && value.length > 0;
  }
  if (q.type === "checkbox") {
    return value === true;
  }
  return typeof value === "string" && value.trim().length > 0;
}

// Server-side required-fields check, used by submitIntakeAction. Walks
// every step + question, skips conditionally-hidden ones (so e.g. the
// "Which metal are you allergic to?" question only counts as missing
// when metal_allergy === "yes"), and returns the list of missing
// required keys. Empty list = ready to submit.
//
// Pure compute; no I/O. Safe to call from server actions. NEVER called
// on the display/read path; already-submitted intakes are not
// re-validated when the practitioner views them.
export function findMissingRequiredAnswers(
  responses: Record<string, unknown>,
  steps: ReadonlyArray<Step> = INTAKE_STEPS,
): string[] {
  const missing: string[] = [];
  for (const step of steps) {
    for (const q of step.questions) {
      if (!q.required) continue;
      if (!isQuestionVisible(q, responses, steps)) continue;
      if (!isAnswerProvided(q, responses[q.key])) {
        missing.push(q.key);
      }
    }
  }
  return missing;
}

// Server-side CHOICE-VALUE check. Companion to findMissingRequiredAnswers:
// that one asks "is there an answer?", this one asks "is the answer one of the
// answers we offered?".
//
// It exists because the response sanitizer (lib/intake/responses.ts) is a KEY
// whitelist that copies values through untouched: by design and by long
// standing, so nothing before this point stops a crafted payload writing
// `diabetes_type: "whatever I like"` into a clinical record. Hiding the control
// in the browser is not a validation.
//
// Canonical yes_no values are exactly "yes" and "no" (CLN-004). Other choices
// are SCOPED TO single_select ON PURPOSE, and the reason is a fact about this
// repository rather than a preference. Across the whole history of
// lib/intake/questions.ts exactly ONE option value has ever been removed from an
// option set: "keloid", from the multi_select CONDITIONS list. So a strict
// membership rule over multi_select answers could permanently wedge the submit
// of an in-progress intake saved before that removal: a real client, unable to
// finish, with no way to clear a value the wizard no longer renders. No
// single_select has ever lost a value, so the same rule over single_select
// cannot strand anyone. Widening this to multi_select needs that legacy value
// dealt with first; it is not a free change.
//
// Unanswered is NOT invalid here: absence is findMissingRequiredAnswers' job,
// and an optional question left blank must stay legal. Conditionally-hidden
// questions are skipped for the same reason they are skipped there.
//
// Pure compute; no I/O. Like findMissingRequiredAnswers it must only ever run
// on a WRITE path: an already-submitted intake is never re-validated, which is
// what keeps a historical record valid when today's option set has moved on.
export function isCanonicalYesNoAnswer(value: unknown): value is "yes" | "no" {
  return value === "yes" || value === "no";
}

export function findInvalidChoiceAnswers(
  responses: Record<string, unknown>,
  steps: ReadonlyArray<Step> = INTAKE_STEPS,
): string[] {
  const invalid: string[] = [];
  for (const step of steps) {
    for (const q of step.questions) {
      if (q.type !== "yes_no" && (q.type !== "single_select" || !q.options)) continue;
      if (!isQuestionVisible(q, responses, steps)) continue;
      const value = responses[q.key];
      // Absent / cleared: not this function's concern. "Absent" is defined
      // EXACTLY as isAnswerProvided defines it: a trimmed empty string,
      // so a whitespace-only value is reported as missing by that gate rather
      // than as invalid by this one. Two gates disagreeing about what counts
      // as an answer is how a value ends up rejected by both and fixable by
      // neither.
      if (value === undefined || value === null) continue;
      if (typeof value === "string" && value.trim() === "") continue;
      if (
        q.type === "yes_no"
          ? !isCanonicalYesNoAnswer(value)
          : typeof value !== "string" || !q.options!.some((o) => o.value === value)
      ) {
        invalid.push(q.key);
      }
    }
  }
  return invalid;
}

// ---------------------------------------------------------------------------
// SHARED QUESTIONNAIRE AUTHORITY
// ---------------------------------------------------------------------------
//
// Everything below exists so that the public client wizard
// (app/intake/[token]/IntakeWizard.tsx) and the practitioner-assisted editor
// (app/(app)/clients/[id]/intake/assist/*) evaluate the questionnaire with ONE
// implementation rather than two that look alike today and drift tomorrow.
//
// Before this, `isVisible` lived privately inside IntakeWizard.tsx as a fork of
// isConditionalSatisfied (which had ZERO importers), and the per-step required /
// email / date-of-birth rules existed only in that component and were never
// re-run server-side. Moving them here is deliberately behaviour-preserving:
// the predicates, the branch order and the exact error strings below are
// transcribed from the wizard as it shipped, and
// tests/lib/intake/questionnaire-authority.test.ts pins that parity against the
// original implementations.

// The step whose questions are the client's own first-person
// acknowledgements. Derived from INTAKE_STEPS rather than hard-coded as `5`
// anywhere downstream, so re-ordering or renumbering steps cannot silently
// move the client-owned boundary.
export const ACKNOWLEDGEMENTS_STEP_ID: number =
  INTAKE_STEPS[INTAKE_STEPS.length - 1]?.id ?? 0;

// The steps a practitioner may fill in while sitting with the client. Every
// step EXCEPT the acknowledgements step.
export const PRACTITIONER_ENTERABLE_STEPS: ReadonlyArray<Step> =
  INTAKE_STEPS.filter((s) => s.id !== ACKNOWLEDGEMENTS_STEP_ID);

// Response keys only the CLIENT may author. Two independent derivations are
// unioned so neither alone is load-bearing:
//
//   1. every question on the acknowledgements step, and
//   2. every `checkbox` question anywhere in the form.
//
// (2) is the future-proofing rule: an acknowledgement checkbox added to some
// other step, or a sixth step appended later, becomes practitioner-forbidden
// automatically without anyone remembering to update a list. `_notes`
// siblings are included so a follow-up note cannot be used as a side channel.
export const CLIENT_OWNED_RESPONSE_KEYS: ReadonlySet<string> = new Set([
  ...INTAKE_STEPS.flatMap((s) =>
    s.questions
      .filter((q) => s.id === ACKNOWLEDGEMENTS_STEP_ID || q.type === "checkbox")
      .flatMap((q) => [q.key, `${q.key}_notes`]),
  ),
  // LEGACY #518, both keys, named EXPLICITLY and load-bearing.
  //
  // Retiring the acknowledgement removed its question from INTAKE_STEPS, which
  // silently removed `ack_electrolysis_nature` from the derivation above. That
  // would have made a historical client-owned answer practitioner-WRITABLE for
  // the first time: the exact opposite of what retirement should do. Both keys
  // are therefore named here so the loud refusal keeps covering them for as
  // long as any intake still carries them.
  //
  // The record key was always explicit (it is not a question); the question key
  // is explicit now for the same reason.
  ELECTROLYSIS_ACKNOWLEDGEMENT.questionKey,
  `${ELECTROLYSIS_ACKNOWLEDGEMENT.questionKey}_notes`,
  ELECTROLYSIS_ACKNOWLEDGEMENT.id,
  // The client's responses to the studio's live consent forms, for exactly
  // the same reason. Reading the studio's consent text and choosing to agree
  // or to deny photo use, is the client's own act. A practitioner sitting
  // with the client may record the health questionnaire; they may not answer
  // this on the client's behalf, and an attempt to is refused rather than
  // quietly dropped.
  INTAKE_CONSENT_RESPONSES.id,
]);

export function isClientOwnedResponseKey(key: string): boolean {
  return CLIENT_OWNED_RESPONSE_KEYS.has(key);
}

// The visible questions of one step for a given response map: the derivation
// that used to be a `useMemo` inside the wizard and had no shared export.
export function visibleQuestionsForStep(
  stepId: number,
  responses: Record<string, unknown>,
  steps: ReadonlyArray<Step> = INTAKE_STEPS,
): ReadonlyArray<Question> {
  const step = stepById(stepId, steps);
  if (!step) return [];
  return step.questions.filter((q) =>
    isQuestionVisible(q, responses, steps),
  );
}

// Email shape check. Deliberately permissive: it rejects obvious typos, not
// undeliverable addresses. Transcribed verbatim from IntakeWizard's EMAIL_RE.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidIntakeEmail(value: string): boolean {
  return EMAIL_RE.test(value.trim());
}

// Date-of-birth range check. `nowMs` is a parameter rather than a call to
// Date.now() so the rule is pure and testable; the wizard passes the real
// clock. Transcribed verbatim from IntakeWizard's date branch, including its
// use of getUTCFullYear.
export function isValidIntakeDate(value: string, nowMs: number): boolean {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return false;
  if (d.getUTCFullYear() < 1900) return false;
  if (d.getTime() > nowMs) return false;
  return true;
}

// The exact copy the wizard shows. Centralised so the assisted editor cannot
// invent its own phrasing for the same failure.
export const ANSWER_ERROR_COPY = {
  required: "Please answer this question to continue.",
  confirm: "Please confirm to continue.",
  email: "Enter a valid email address.",
  date: "Enter a valid date of birth.",
} as const;

export type AnswerErrors = Record<string, string>;

// Per-question validation over an ALREADY-VISIBLE question list. Returns a
// key -> message map; empty means the step may advance.
//
// Branch order matters and is preserved from the wizard: multi_select and
// checkbox short-circuit, so the email and date rules only ever apply to the
// non-empty-string branch.
export function validateVisibleAnswers(
  questions: ReadonlyArray<Question>,
  responses: Record<string, unknown>,
  nowMs: number,
): AnswerErrors {
  const errors: AnswerErrors = {};
  for (const q of questions) {
    if (!q.required) continue;
    const v = responses[q.key];
    if (q.type === "multi_select") {
      if (!Array.isArray(v) || v.length === 0) {
        errors[q.key] = ANSWER_ERROR_COPY.required;
      }
      continue;
    }
    if (q.type === "checkbox") {
      if (v !== true) {
        errors[q.key] = ANSWER_ERROR_COPY.confirm;
      }
      continue;
    }
    if (typeof v !== "string" || v.trim() === "") {
      errors[q.key] = ANSWER_ERROR_COPY.required;
      continue;
    }
    if (q.key === "email" && !isValidIntakeEmail(v)) {
      errors[q.key] = ANSWER_ERROR_COPY.email;
    }
    if (q.type === "date" && !isValidIntakeDate(v, nowMs)) {
      errors[q.key] = ANSWER_ERROR_COPY.date;
    }
  }
  return errors;
}
