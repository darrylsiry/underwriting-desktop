from decimal import Decimal as D

import pytest

from app import engine
from app.engine import FactorTable, RateTables, RatingError, RatingInput, rate


@pytest.fixture
def tables():
    def band(**kv):
        return FactorTable("band", {k.lstrip("_"): (D(str(v)), k) for k, v in kv.items()})

    return RateTables(
        version_id=1,
        version_label="test",
        classes={"92215": {"description": "Electrical", "base_rate": D("6.50"), "min_premium": D("2500")}},
        factors={
            "territory": FactorTable("exact", {"TX": (D("1.10"), "Texas"), "OK": (D("0.95"), "Oklahoma")}),
            "ilf": FactorTable("exact", {"1000000/2000000": (D("1.00"), "$1M/$2M")}),
            "deductible": band(_0=1.00, _5000=0.93),
            "residential_pct": band(_0=1.00, _76=1.20),
            "subcontracted_pct": band(_0=1.00, _50=1.10),
            "height_ft": band(_0=1.00, _30=1.10),
            "no_sub_coi": FactorTable("exact", {"true": (D("1.25"), "No COIs")}),
        },
        parameters={
            "schedule_mod_min": D("0.75"), "schedule_mod_max": D("1.25"),
            "experience_mod_min": D("0.80"), "experience_mod_max": D("1.50"),
            "policy_fee": D("250"), "sl_tax.TX": D("0.0489"),
        },
    )


def make(**overrides):
    base = dict(class_code="92215", gross_receipts=1_000_000, states=["TX"], home_state="TX",
                occurrence_limit=1_000_000, aggregate_limit=2_000_000)
    return RatingInput(**(base | overrides))


def test_base_case(tables):
    r = rate(tables, make())
    # 6.50 × 1,000 × 1.10 territory = 7,150
    assert r.premium == D("7150")
    assert r.policy_fee == D("250")
    assert r.surplus_lines_tax == D("362")  # (7150 + 250) × 4.89% = 361.86
    assert r.total == D("7762")
    assert [line.step for line in r.worksheet][:3] == ["Base premium", "Territory", "Increased limits"]


def test_worst_territory_applies(tables):
    r = rate(tables, make(states=["OK", "TX"]))
    assert r.worksheet[1].factor == D("1.10")


def test_bands_pick_largest_lower_bound(tables):
    r = rate(tables, make(deductible=7500, residential_pct=80, max_height_ft=35))
    factors = {line.step: line.factor for line in r.worksheet}
    assert factors["Deductible"] == D("0.93")
    assert factors["Residential exposure"] == D("1.20")
    assert factors["Working height"] == D("1.10")


def test_uninsured_subs_load_only_when_subbing(tables):
    with_subs = rate(tables, make(subcontracted_pct=60, subcontractor_coi_required=False))
    no_subs = rate(tables, make(subcontracted_pct=0, subcontractor_coi_required=False))
    assert "Uninsured subcontractors" in [line.step for line in with_subs.worksheet]
    assert "Uninsured subcontractors" not in [line.step for line in no_subs.worksheet]


def test_minimum_premium(tables):
    r = rate(tables, make(gross_receipts=100_000))
    assert r.minimum_premium_applied and r.premium == D("2500")


def test_schedule_mod_bounds(tables):
    assert rate(tables, make(schedule_mod=D("0.80"))).premium == D("5720")
    with pytest.raises(RatingError, match="outside the allowed range"):
        rate(tables, make(schedule_mod=D("0.60")))


@pytest.mark.parametrize("field,value,msg", [
    ("class_code", "99999", "Class code 99999"),
    ("states", ["ZZ"], "territory"),
    ("occurrence_limit", 5_000_000, "ilf"),
])
def test_unrateable_inputs(tables, field, value, msg):
    with pytest.raises(RatingError, match=msg):
        rate(tables, make(**{field: value}))


def test_missing_mod_bounds_is_a_rating_error(tables):
    del tables.parameters["experience_mod_max"]
    with pytest.raises(RatingError, match="no experience mod bounds"):
        rate(tables, make())


def test_experience_mod_applies_and_is_bounded(tables):
    """CR-235: no test applied a mod, or checked one out of bounds is refused."""
    r = rate(tables, make(experience_mod=D("0.90")))
    assert r.premium == D("6435")   # 7,150 × 0.90
    assert next(line for line in r.worksheet if line.step == "Experience mod").factor == D("0.90")
    with pytest.raises(RatingError, match="Experience mod"):
        rate(tables, make(experience_mod=D("0.50")))


def test_money_rounds_half_up():
    """CR-235: half-even would pass every other test."""
    assert engine._money(D("0.5")) == 1 and engine._money(D("2.5")) == 3 and engine._money(D("7149.5")) == 7150


def test_base_rate_is_shown_with_every_decimal_it_has(tables):
    """CR-208: a rate of 9.4049 read $9.40, so the renewal memo missed an edit in the third or fourth decimal."""
    tables.classes["92215"]["base_rate"] = D("9.4049")
    assert "$9.4049 per $1,000" in rate(tables, make()).worksheet[0].detail
    tables.classes["92215"]["base_rate"] = D("6.5000")   # as the numeric(10,4) column returns it
    assert "$6.50 per $1,000" in rate(tables, make()).worksheet[0].detail


def test_a_deductible_below_the_first_credit_is_not_called_no_deductible(tables):
    """CR-255: the lowest band is labelled for no deductible, and $1-$999 falls in it."""
    tables.factors["deductible"] = FactorTable("band", {
        "0": (D("1.00"), "No deductible"), "1000": (D("0.98"), "$1,000+"), "2500": (D("0.96"), "$2,500+")})

    def line(r):
        return next(w for w in r.worksheet if w.step == "Deductible")

    small = line(rate(tables, make(deductible=D("500"))))
    assert small.detail == "Under $1,000" and small.factor == D("1.00")
    assert line(rate(tables, make(deductible=D("0")))).detail == "No deductible"
    assert line(rate(tables, make(deductible=D("1000")))).detail == "$1,000+"
    assert line(rate(tables, make(deductible=D("2000")))).detail == "$1,000+"
