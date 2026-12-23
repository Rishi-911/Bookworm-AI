from fastapi import UploadFile, File, HTTPException, APIRouter
from components.embedding import generateEmbeddings
from components.vector_db import store_embeddings
from components.chunking import create_chunks
from components.loader import load_file
from uuid import uuid4
import logging

router = APIRouter()
logger = logging.getLogger(__name__)


@router.post("/upload_file")
def upload_file(file: UploadFile = File(...)):

    if file.content_type != "application/pdf":
        raise HTTPException(
            status_code=400,
            detail="Only PDFs are allowed"
        )

    try:
        pages = load_file(file)

        if not pages:
            raise HTTPException(
                status_code=400,
                detail="No extractable text found in the PDF"
            )

        chunks = create_chunks(pages)

        if not chunks:
            raise HTTPException(
                status_code=400,
                detail="No valid chunks generated"
            )

        source = file.filename
        document_id = str(uuid4())

        embeddings = generateEmbeddings(chunks)

        store_embeddings(
            chunks, embeddings, document_id, source
        )

        return {
            "message": "PDF processed successfully",
            "document_id": document_id,
            "source": source
        }

    except HTTPException:
        raise

    except Exception:
        logger.exception("PDF processing failed")

        raise HTTPException(
            status_code=500,
            detail="Failed to process PDF"
        )