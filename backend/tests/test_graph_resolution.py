import uuid

from app.graph.extraction import ground, grounding_score
from app.graph.resolution import (
    ExistingEntity,
    Mention,
    cluster_document_mentions,
    match_score,
    normalize_name,
    resolve_against_workspace,
)
from app.graph.schema import ChunkExtraction, EntityType, ExtractedEntity, ExtractedRelationship

DOC = uuid.uuid4()


def mention(name, etype=EntityType.VENDOR, aliases=(), chunk=None):
    return Mention(
        chunk_id=chunk or uuid.uuid4(),
        name=name,
        type=etype,
        description="",
        aliases=list(aliases),
        properties={},
        evidence=name,
        confidence=0.9,
    )


def existing(name, etype="Vendor", group="organization", names=None, scope=None, neighbours=()):
    return ExistingEntity(
        id=uuid.uuid4(),
        name=name,
        type=etype,
        group=group,
        names=names or {normalize_name(name)},
        document_scope=scope,
        neighbor_names=set(neighbours),
    )


def test_normalize_strips_legal_suffixes_and_punctuation():
    assert normalize_name("Microsoft Corporation") == "microsoft"
    assert normalize_name("Microsoft Corp.") == "microsoft"
    assert normalize_name("The Contoso Rail B.V.") == "contoso rail"
    assert normalize_name("Smith & Sons Ltd") == "smith and sons"
    assert normalize_name("Ltd") == "ltd"  # never reduce a name to nothing


def test_organization_short_and_long_forms_match():
    long = {normalize_name("Vendor Alpha Components Ltd.")}
    short = {normalize_name("Vendor Alpha")}
    assert match_score(long, short, "organization") >= 0.85
    # ...but a single shared word is not enough.
    assert match_score({"alpha"}, {"alpha bank"}, "organization") < 0.85


def test_codes_differing_only_in_digits_never_merge():
    assert match_score({"hx 200"}, {"hx 300"}, "item") < 0.72
    assert match_score({"hx 200 actuators"}, {"hx 300 actuators"}, "item") < 0.72


def test_coded_items_with_generic_nouns_merge():
    assert match_score({"hx 200 actuators"}, {"hx 200"}, "item") >= 0.85
    clusters = cluster_document_mentions(
        [mention("HX-200", EntityType.COMPONENT), mention("HX-200 hydraulic actuator", EntityType.COMPONENT),
         mention("HX-200 actuators", EntityType.COMPONENT)]
    )
    # "hydraulic" is descriptive but not generic, so that form stays apart unless aliased.
    assert sorted(len(c.mentions) for c in clusters) == [1, 2]
    # Without a code, generic nouns don't create matches ("Rail unit" vs "Rail").
    assert match_score({"rail unit"}, {"rail"}, "item") < 0.85


def test_within_document_clustering_uses_aliases_and_ignores_roles():
    a = mention("Vendor Alpha Components Ltd.", aliases=["Vendor Alpha", "Supplier"])
    b = mention("Vendor Alpha")
    c = mention("Helix Sensing GmbH", aliases=["Supplier"])  # same role word, different company
    clusters = cluster_document_mentions([a, b, c])
    assert sorted(len(cl.mentions) for cl in clusters) == [1, 2]
    merged = next(cl for cl in clusters if len(cl.mentions) == 2)
    assert merged.display_name == "Vendor Alpha Components Ltd."


def test_vendor_and_company_types_can_resolve_together():
    clusters = cluster_document_mentions([mention("Northwind Logistics Inc.", EntityType.COMPANY)])
    known = existing("Northwind Logistics", etype="Vendor")
    resolve_against_workspace(clusters, [known], DOC)
    assert clusters[0].entity_id == known.id and not clusters[0].is_new


def test_different_types_never_merge():
    clusters = cluster_document_mentions([mention("Orion", EntityType.PROJECT)])
    known = existing("Orion", etype="Product", group="item")
    resolve_against_workspace(clusters, [known], DOC)
    assert clusters[0].is_new


def test_fuzzy_match_needs_context_to_merge():
    known = existing("Northwind Logistix", neighbours={"product x"})
    # Same near-identical name, but no shared neighbour: kept separate, flagged.
    alone = cluster_document_mentions([mention("Northwind Logistics")])
    dups = resolve_against_workspace(alone, [known], DOC)
    assert alone[0].is_new
    assert [d.other_id for d in dups] == [known.id]

    # With a shared neighbour the evidence is strong enough to merge.
    linked = cluster_document_mentions([mention("Northwind Logistics")])
    linked[0].neighbor_names = {"product x"}
    resolve_against_workspace(linked, [known], uuid.uuid4())
    assert linked[0].entity_id == known.id


def test_literal_values_only_merge_within_their_document():
    date_elsewhere = existing("31 December 2026", etype="Date", group="date", scope=str(uuid.uuid4()))
    clusters = cluster_document_mentions([mention("31 December 2026", EntityType.DATE)])
    resolve_against_workspace(clusters, [date_elsewhere], DOC)
    assert clusters[0].is_new

    same_doc = existing("31 December 2026", etype="Date", group="date", scope=str(DOC))
    clusters = cluster_document_mentions([mention("31 December 2026", EntityType.DATE)])
    resolve_against_workspace(clusters, [same_doc], DOC)
    assert clusters[0].entity_id == same_doc.id


def test_new_entities_in_a_batch_resolve_to_each_other():
    a = cluster_document_mentions([mention("Vendor Alpha Components Ltd.")])
    b = cluster_document_mentions([mention("Vendor Alpha Components Limited")])
    resolve_against_workspace(a + b, [], DOC)
    assert a[0].entity_id == b[0].entity_id


TEXT = "Vendor Alpha supplies the HX-200 actuator. Product X uses the HX-200."


def test_grounding_keeps_quoted_facts_and_drops_invented_ones():
    extraction = ChunkExtraction(
        entities=[
            ExtractedEntity(name="Vendor Alpha", type="Vendor", description="", evidence="Vendor Alpha supplies the HX-200 actuator.", confidence=0.9),
            ExtractedEntity(name="HX-200", type="Component", description="", evidence="Vendor Alpha supplies the HX-200 actuator.", confidence=0.9),
            ExtractedEntity(name="Product X", type="Product", description="", evidence="Product X uses the HX-200.", confidence=0.9),
            # Named entity that the text never mentions.
            ExtractedEntity(name="Contoso", type="Company", description="", evidence="Contoso buys actuators.", confidence=0.9),
        ],
        relationships=[
            ExtractedRelationship(source="Vendor Alpha", target="HX-200", type="SUPPLIES", description="", evidence="Vendor Alpha supplies the HX-200 actuator.", confidence=0.9),
            # Evidence not in the text.
            ExtractedRelationship(source="Product X", target="Vendor Alpha", type="DEPENDS_ON", description="", evidence="Product X depends entirely on Vendor Alpha.", confidence=0.95),
            # Endpoint not among extracted entities.
            ExtractedRelationship(source="Contoso", target="Product X", type="USES", description="", evidence="Product X uses the HX-200.", confidence=0.9),
        ],
    )
    graph = ground(extraction, TEXT)
    assert {g.entity.name for g in graph.entities} == {"Vendor Alpha", "HX-200", "Product X"}
    assert [(r.relationship.source, r.relationship.type.value) for r in graph.relationships] == [("Vendor Alpha", "SUPPLIES")]
    assert graph.dropped == 3


def test_grounding_tolerates_whitespace_and_quote_differences():
    assert grounding_score('Vendor   Alpha supplies the "HX-200" actuator.', TEXT) == 1.0
    assert grounding_score("Vendor Alpha supplys the HX-200 actuator", TEXT) > 0.9
    assert grounding_score("Something else entirely happened here", TEXT) < 0.6


def test_product_and_component_labels_resolve_together():
    clusters = cluster_document_mentions([mention("HX-200", EntityType.PRODUCT)])
    known = existing("HX-200", etype="Component", group="item")
    resolve_against_workspace(clusters, [known], DOC)
    assert clusters[0].entity_id == known.id


def test_standards_resolve_across_policy_and_regulation_labels():
    known = existing("ISO 9001:2015", etype="Regulation", group="governance")
    for name, etype in [("ISO 9001:2015", EntityType.POLICY), ("ISO 9001:2015 standard", EntityType.REGULATION)]:
        clusters = cluster_document_mentions([mention(name, etype)])
        resolve_against_workspace(clusters, [known], DOC)
        assert clusters[0].entity_id == known.id, name
    # Different editions remain different standards.
    clusters = cluster_document_mentions([mention("ISO 9001:2008", EntityType.REGULATION)])
    resolve_against_workspace(clusters, [known], DOC)
    assert clusters[0].is_new
