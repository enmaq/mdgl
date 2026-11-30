package mdgl_test

import (
	"reflect"
	"testing"

	"github.com/enmaq/mdgl/go"
)

// TQ-2-0821: diagnostics name what the cell renderer cannot show; parsing
// and rendering are unchanged.
func TestSceneTextDiagnosticsWideAndTruncated(t *testing.T) {
	scene := mustScene(t, "scene width=40 height=6 fallback=end\n"+
		"actor a = rect(30,4,border=round,title=\"⚡ Hood Canal 9:00 🚗 Lake Crescent 10:55\") at (1,1)\n"+
		"actor b = text(\"ok 🚗\") at (0,5)\n"+
		"actor c = rect(5,3,title=\"Box\") at (34,0)\n")
	errs, warnings := scene.TextDiagnostics()
	wantErrs := []mdgl.Diag{
		{Line: 2, Col: 1, Message: `actor a title: wide glyph "⚡" renders as U+FFFD; use a one-cell character`},
		{Line: 3, Col: 1, Message: `actor b text: wide glyph "🚗" renders as U+FFFD; use a one-cell character`},
	}
	wantWarnings := []mdgl.Diag{{Line: 2, Col: 1, Message: "actor a title 39 cells > inner width 28; truncated"}}
	if !reflect.DeepEqual(errs, wantErrs) || !reflect.DeepEqual(warnings, wantWarnings) {
		t.Fatalf("errs=%+v warnings=%+v", errs, warnings)
	}
	plain := mustScene(t, "scene width=10 height=3 fallback=end\nactor c = rect(5,3,title=\"Box\") at (0,0)\n")
	if errs, warnings := plain.TextDiagnostics(); errs != nil || warnings != nil {
		t.Fatalf("plain scene: %+v %+v", errs, warnings)
	}
}
