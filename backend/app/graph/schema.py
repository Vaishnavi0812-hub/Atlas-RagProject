"""Knowledge-graph vocabulary and the structured extraction schema.

Entity and relationship types are closed sets: the LLM must choose from them,
which keeps the graph queryable and lets relationship types be used safely as
native Neo4j relationship types.
"""

from enum import StrEnum

from pydantic import BaseModel, Field, field_validator


class EntityType(StrEnum):
    COMPANY = "Company"
    VENDOR = "Vendor"
    PRODUCT = "Product"
    COMPONENT = "Component"
    SERVICE = "Service"
    CONTRACT = "Contract"
    PROJECT = "Project"
    TECHNOLOGY = "Technology"
    REGULATION = "Regulation"
    POLICY = "Policy"
    FINANCIAL_FIGURE = "FinancialFigure"
    DATE = "Date"
    LOCATION = "Location"
    DEPARTMENT = "Department"
    ASSET = "Asset"
    PERSON = "Person"


class RelationType(StrEnum):
    SUPPLIES = "SUPPLIES"
    MANUFACTURES = "MANUFACTURES"
    DEPENDS_ON = "DEPENDS_ON"
    USES = "USES"
    PART_OF = "PART_OF"
    OWNED_BY = "OWNED_BY"
    GOVERNED_BY = "GOVERNED_BY"
    PARTY_TO = "PARTY_TO"
    SIGNED_WITH = "SIGNED_WITH"
    EXPIRES_ON = "EXPIRES_ON"
    HAS_VALUE = "HAS_VALUE"
    LOCATED_IN = "LOCATED_IN"
    AFFECTS = "AFFECTS"
    FUNDED_BY = "FUNDED_BY"
    RESPONSIBLE_FOR = "RESPONSIBLE_FOR"
    ASSOCIATED_WITH = "ASSOCIATED_WITH"


RELATION_DEFINITIONS: dict[RelationType, str] = {
    RelationType.SUPPLIES: "A provides B, where B is a product, component or service (supplier → item supplied).",
    RelationType.MANUFACTURES: "A makes or builds B (maker → product/component).",
    RelationType.DEPENDS_ON: "A cannot function or proceed without B (dependent → dependency).",
    RelationType.USES: "A uses, deploys or incorporates B (user → thing used), e.g. a project uses a product.",
    RelationType.PART_OF: "A is a part, phase or sub-unit of B (part → whole).",
    RelationType.OWNED_BY: "A is owned, operated or managed by B (asset → owner).",
    RelationType.GOVERNED_BY: "A is governed, regulated or delivered under B, where B is a contract, policy or regulation.",
    RelationType.PARTY_TO: "Organization A is a party to contract B.",
    RelationType.SIGNED_WITH: "Organization A has an agreement with organization B.",
    RelationType.EXPIRES_ON: "Contract or agreement A expires or ends on date B.",
    RelationType.HAS_VALUE: "A has the monetary value, price, budget or amount B.",
    RelationType.LOCATED_IN: "A is located in, based in or delivered to location B.",
    RelationType.AFFECTS: "A (an event, risk or issue) affects B.",
    RelationType.FUNDED_BY: "A is funded or sponsored by B.",
    RelationType.RESPONSIBLE_FOR: "Person or department A is responsible for B.",
    RelationType.ASSOCIATED_WITH: "A clear, stated association that fits no more specific type.",
}

# Types the model may use interchangeably for the same real-world thing.
# Company/Vendor are both organisations; Product/Component are both items
# (one document calls the HX-200 a product, another a component). Entities in
# the same group may resolve to one another.
TYPE_GROUPS: dict[EntityType, str] = {
    EntityType.COMPANY: "organization",
    EntityType.VENDOR: "organization",
    EntityType.PRODUCT: "item",
    EntityType.COMPONENT: "item",
    # A standard like ISO 9001 gets labelled Regulation in one document and
    # Policy in another.
    EntityType.REGULATION: "governance",
    EntityType.POLICY: "governance",
}

# Literal values: the same date or amount in two documents is not the same
# real-world thing, and merging them would invent connections between
# unrelated documents. They are only merged within one document.
DOCUMENT_SCOPED_TYPES = {EntityType.DATE, EntityType.FINANCIAL_FIGURE}


def type_group(entity_type: EntityType | str) -> str:
    entity_type = EntityType(entity_type)
    return TYPE_GROUPS.get(entity_type, entity_type.value.lower())


# ---------------------------------------------------------------- LLM output


class ExtractedProperty(BaseModel):
    key: str = Field(description="Property name, e.g. iso_date, amount, currency, period, unit.")
    value: str


class ExtractedEntity(BaseModel):
    name: str = Field(description="Full name as written in the text, e.g. 'Vendor Alpha Components Ltd.'.")
    type: EntityType
    description: str = Field(description="One sentence describing the entity, using only facts in the text.")
    aliases: list[str] = Field(default_factory=list, description="Other names or defined terms used for it in this text.")
    properties: list[ExtractedProperty] = Field(default_factory=list)
    evidence: str = Field(description="Exact sentence or phrase from the text that mentions the entity.")
    confidence: float = Field(ge=0, le=1)

    @field_validator("name", "description", "evidence")
    @classmethod
    def _strip(cls, v: str) -> str:
        return " ".join(v.split())


class ExtractedRelationship(BaseModel):
    source: str = Field(description="Name of the source entity, exactly as given in `entities`.")
    target: str = Field(description="Name of the target entity, exactly as given in `entities`.")
    type: RelationType
    description: str = Field(description="Short statement of the fact, e.g. 'Vendor Alpha supplies the HX-200 actuator'.")
    evidence: str = Field(description="Exact sentence from the text that states this relationship.")
    confidence: float = Field(ge=0, le=1)

    @field_validator("source", "target", "description", "evidence")
    @classmethod
    def _strip(cls, v: str) -> str:
        return " ".join(v.split())


class ChunkExtraction(BaseModel):
    entities: list[ExtractedEntity] = Field(default_factory=list)
    relationships: list[ExtractedRelationship] = Field(default_factory=list)
