import os
from dotenv import load_dotenv
from openai import OpenAI

load_dotenv()

client = OpenAI(
    api_key=os.getenv("OPENROUTER_API_KEY"),
    base_url=os.getenv("OPENROUTER_BASE_URL")
)

MODEL = "google/gemini-embedding-001"


def generateEmbeddings(chunks):
    texts = [chunk["text"] for chunk in chunks]

    response = client.embeddings.create(
        model=MODEL,
        input=texts
    )

    return [item.embedding for item in response.data]


def generate_embeddings_queries(query):
    if not query or not query.strip():
        raise ValueError("Query cannot be empty")

    response = client.embeddings.create(
        model=MODEL,
        input=query
    )

    return response.data[0].embedding