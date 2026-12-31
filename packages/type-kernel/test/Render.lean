import Union.Render

open Union.Render

namespace RenderExamples

structure Formula where
  latex : String
  note : Option String

def formula : Projection Formula :=
  ⟨"formula", .math, fun f => .ok ⟨f.latex⟩⟩

def note : Projection Formula :=
  ⟨"note", .markdown, fun f => do
    let text ← requireSlot "note" f.note
    return ⟨text⟩⟩

def raw : Projection Formula :=
  ⟨"raw", .source, fun f => .ok ⟨f.latex⟩⟩

def code : Projection Formula :=
  ⟨"code", .code, fun f => .ok ⟨f.latex, "latex"⟩⟩

def table : Projection Formula :=
  ⟨"table", .table, fun f => .ok ⟨#["name", "value"], [#v["formula", f.latex]]⟩⟩

def model : EntityType Formula String where
  construct := fun s => if s.isEmpty then .error .invalidValue else .ok ⟨s, none⟩
  views := [formula, note, raw, code, table]
  distinctIds := by decide

def e : Entity model := ⟨⟨"x^2", none⟩, none⟩

example : model.make "x^2" = .ok e := rfl
example : model.make "" = .error .invalidValue := rfl
example : e.render = .ok ⟨.math, ⟨"x^2"⟩⟩ := rfl
example : e.choose "html" = .error (.unknownView "html") := rfl
example : (e.choose "note" >>= Entity.render) = .error (.missingSlot "note") := rfl
example : (e.choose "code" >>= Entity.render) = .ok ⟨.code, ⟨"x^2", "latex"⟩⟩ := rfl
example : (e.choose "raw" >>= Entity.render) = .ok ⟨.source, ⟨"x^2"⟩⟩ := rfl
example : (e.choose "table" >>= Entity.render) =
    .ok ⟨.table, ⟨#["name", "value"], [#v["formula", "x^2"]]⟩⟩ := rfl
example : (e.choose "raw" >>= fun x => x.reset.render) = e.render := rfl

def empty : EntityType String String := ⟨Except.ok, [], by decide⟩
example : (empty.make "x" >>= Entity.render) = .error .noViews := rfl

-- Each rejected term has a well-typed control. These examples must stop compiling
-- if a new arbitrary kind, mismatched payload, ragged row or unregistered choice slips in.
example : RenderKind := by
  fail_if_success exact .html
  exact .math

example : Payload .math := by
  fail_if_success exact (⟨"x", "lean"⟩ : Payload .code)
  exact ⟨"x"⟩

example : Payload .table := by
  fail_if_success exact ⟨#["a", "b"], [#v["one"]]⟩
  exact ⟨#["a", "b"], [#v["one", "two"]]⟩

example : EntityType Formula String := by
  fail_if_success exact ⟨model.construct, [formula, formula], by decide⟩
  exact model

example : Entity empty := by
  fail_if_success exact ⟨"x", some ⟨⟨"fake", .source, fun x => .ok ⟨x⟩⟩, by constructor⟩⟩
  exact ⟨"x", none⟩

end RenderExamples
