import Lean.Elab.BuiltinCommand
import Lean.Util.CollectAxioms

/-!
The model uses validated IDs within one workspace and revision snapshot.
It reasons about identity and projection. URL, timestamp and reference
validation belong to the importing runtime.
-/
namespace Union.Algorithms

inductive Domain where
  | problem | topic | listing | account | submission

structure Key (domain : Domain) where
  value : String
  deriving DecidableEq

abbrev ProblemId := Key .problem
abbrev TopicId := Key .topic
abbrev ListingId := Key .listing
abbrev AccountId := Key .account
abbrev SubmissionId := Key .submission

structure Topic where
  id : TopicId
  name : String

structure AlgorithmProblem where
  id : ProblemId
  title : String
  statement : Option String := none
  input : Option String := none
  output : Option String := none
  constraints : List String := []
  topicIds : List TopicId := []
  variantOf : Option ProblemId := none

inductive Platform where
  | codeforces | leetcode | luogu
  deriving DecidableEq

inductive Difficulty where
  | label (text : String)
  | rating (value : Fin 9007199254740992)

structure Listing where
  id : ListingId
  site : Platform
  externalId : String
  problemId : ProblemId
  url : String
  difficulty : Option Difficulty := none
  contest : Option String := none

inductive PracticeState where
  | unattempted | attempted | accepted
  deriving DecidableEq

structure Progress where
  accountId : AccountId
  listingId : ListingId
  state : PracticeState
  review : Bool
  notes : Option String := none
  deriving DecidableEq

structure Submission where
  id : SubmissionId
  accountId : AccountId
  listingId : ListingId
  verdict : String
  submittedAt : String
  language : Option String := none
  sourceRef : Option String := none

/-- A missing record is unknown, distinct from an observed unattempted state. -/
abbrev ProgressIndex := AccountId → ListingId → Option Progress

def record (before : ProgressIndex) (p : Progress) : ProgressIndex :=
  fun account listing =>
    if account = p.accountId ∧ listing = p.listingId then some p else before account listing

theorem record_here (before : ProgressIndex) (p : Progress) :
    record before p p.accountId p.listingId = some p :=
  ite_eq_left ⟨rfl, rfl⟩

theorem other_account_unchanged (before : ProgressIndex) (p : Progress)
    (account : AccountId) (listing : ListingId) (different : account ≠ p.accountId) :
    record before p account listing = before account listing :=
  ite_eq_right (fun h => different h.1)

theorem other_listing_unchanged (before : ProgressIndex) (p : Progress)
    (account : AccountId) (listing : ListingId) (different : listing ≠ p.listingId) :
    record before p account listing = before account listing :=
  ite_eq_right (fun h => different h.2)

/-- Inside one catalog a listing ID belongs to exactly one platform.
The statement also applies when both websites publish the same problem. -/
theorem other_site_unchanged (before : ProgressIndex) (p : Progress)
    (siteOf : ListingId → Platform) (listing : ListingId)
    (different : siteOf listing ≠ siteOf p.listingId) :
    record before p p.accountId listing = before p.accountId listing :=
  other_listing_unchanged before p _ _ (fun same => different (congrArg siteOf same))

private theorem fresh_cons {id first : ProblemId} {tail : List ProblemId}
    (apart : id ≠ first) (fresh : id ∉ tail) : id ∉ first :: tail := by
  intro h
  cases h with
  | head => exact apart rfl
  | tail _ prev => exact fresh prev

-- Avoid relying on propositional extensionality in the library's membership decider.
private def membership (id : ProblemId) : (seen : List ProblemId) → Decidable (id ∈ seen)
  | [] => isFalse (fun h => nomatch h)
  | first :: tail =>
    if same : id = first then isTrue (same.symm ▸ List.Mem.head _)
    else match membership id tail with
    | isTrue known => isTrue (.tail _ known)
    | isFalse fresh => isFalse (fresh_cons same fresh)

-- First occurrence order, with an explicit seen set for the induction invariant.
private def project (seen : List ProblemId) : List Listing → List ProblemId
  | [] => []
  | row :: tail =>
    @ite _ (row.problemId ∈ seen) (membership row.problemId seen)
      (project seen tail) (row.problemId :: project (row.problemId :: seen) tail)

private theorem project_sound (id : ProblemId) (seen : List ProblemId) (rows : List Listing)
    (found : id ∈ project seen rows) :
    id ∉ seen ∧ ∃ row ∈ rows, row.problemId = id := by
  induction rows generalizing seen with
  | nil => cases found
  | cons first rest ih =>
    unfold project at found
    split at found
    · obtain ⟨fresh, row, hi, he⟩ := ih seen found
      exact ⟨fresh, row, .tail _ hi, he⟩
    · rename_i fresh
      cases found with
      | head => exact ⟨fresh, first, .head _, rfl⟩
      | tail _ hi =>
        obtain ⟨notSeen, row, present, he⟩ := ih _ hi
        exact ⟨fun h => notSeen (.tail _ h), row, .tail _ present, he⟩

private theorem project_complete (row : Listing) (seen : List ProblemId) (rows : List Listing)
    (present : row ∈ rows) (fresh : row.problemId ∉ seen) :
    row.problemId ∈ project seen rows := by
  induction rows generalizing seen with
  | nil => cases present
  | cons first rest ih =>
    unfold project
    split
    · rename_i old
      cases present with
      | head => exact False.elim (fresh old)
      | tail _ hi => exact ih seen hi fresh
    · by_cases same : row.problemId = first.problemId
      · rw [same]
        exact .head _
      · cases present with
        | head => exact False.elim (same rfl)
        | tail _ hi => exact .tail _ (ih _ hi (fresh_cons same fresh))

private theorem project_unique (seen : List ProblemId) (rows : List Listing) :
    (project seen rows).Nodup := by
  induction rows generalizing seen with
  | nil => exact List.Pairwise.nil
  | cons first rest ih =>
    unfold project
    split
    · exact ih _
    · refine List.Pairwise.cons ?_ (ih _)
      intro id found equal
      exact (project_sound id _ _ found).1 (equal ▸ List.Mem.head _)

/-- Deduplicate after filtering listings. Titles and variant links do not identify problems. -/
def problemIds (rows : List Listing) : List ProblemId := project [] rows

theorem problemIds_exact (rows : List Listing) (id : ProblemId) :
    id ∈ problemIds rows ↔ ∃ row ∈ rows, row.problemId = id := by
  constructor
  · exact fun h => (project_sound id [] rows h).2
  · rintro ⟨row, present, rfl⟩
    exact project_complete row [] rows present (fun h => nomatch h)

theorem problemIds_nodup (rows : List Listing) : (problemIds rows).Nodup :=
  project_unique [] rows

run_cmd do
  for name in [``record_here, ``other_account_unchanged, ``other_listing_unchanged,
               ``other_site_unchanged, ``problemIds_exact, ``problemIds_nodup] do
    for ax in ← Lean.collectAxioms name do
      throwError "{name} depends on unapproved axiom {ax}"

end Union.Algorithms
