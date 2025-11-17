require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');

const app = express();
const PORT = 3001;

app.use(cors());
app.use(express.static('public'));

let authToken = null;
let apiUrl = null;
let accountId = null;
let bucketId = null;

async function authorizeAccount() {
    try {
        const keyId = process.env.B2_KEY_ID;
        const appKey = process.env.B2_APPLICATION_KEY;
        const authString = Buffer.from(`${keyId}:${appKey}`).toString('base64');
        const response = await axios.post(`${process.env.B2_API_URL || 'https://api.backblazeb2.com'}/b2api/v2/b2_authorize_account`, {}, {
            headers: {
                Authorization: `Basic ${authString}`
            }
        });
        const data = response.data;
        authToken = data.authorizationToken;
        apiUrl = data.apiUrl;
        accountId = data.accountId;
        return data;
    } catch (error) {
        console.error('Authorization failed:', error.response?.data || error.message);
        throw error;
    }
}

async function getBucketId() {
    const authData = await authorizeAccount();
    const response = await axios.post(`${apiUrl}/b2api/v2/b2_list_buckets`, {
        accountId,
        bucketName: process.env.B2_BUCKET_NAME
    }, {
        headers: { Authorization: authToken }
    });
    return response.data.buckets[0].bucketId;
}

async function ensureAuthorized() {
    if (!authToken || !bucketId) {
        await authorizeAccount();
        bucketId = await getBucketId();
    }
}

app.get('/api/files', async (req, res) => {
    try {
        await ensureAuthorized();
        const prefix = req.query.prefix || '';
        const response = await axios.post(`${apiUrl}/b2api/v2/b2_list_file_names`, {
            bucketId,
            startFileName: prefix,
            prefix,
            delimiter: '/',
            maxFileCount: 1000
        }, {
            headers: { Authorization: authToken }
        });
        const files = response.data.files || [];
        const folders = (response.data.folders || []).map(folder => ({
            name: folder.folderName.slice(prefix.length).slice(0, -1), // remove prefix and trailing /
            size: 0,
            uploadTimestamp: null,
            isFolder: true
        }));
        const items = [...folders, ...files.map(file => ({
            name: file.fileName.slice(prefix.length),
            size: file.size,
            uploadTimestamp: file.uploadTimestamp,
            isFolder: false,
            fileId: file.fileId,
            fileName: file.fileName
        }))];
        res.json({ items, prefix });
    } catch (error) {
        console.error('List files failed:', error.response?.data || error.message);
        res.status(500).json({ error: 'Failed to list files' });
    }
});

app.use('/api/download', async (req, res, next) => {
    try {
        await ensureAuthorized();
        const fileName = decodeURIComponent(req.path.slice(1)); // slice leading '/' since app.use('/api/download', ...)
        if (!fileName) {
            return res.status(400).json({ error: 'No filename provided' });
        }
        const downloadUrl = `${apiUrl}/b2api/v2/b2_download_file_by_name`;
        const response = await axios.get(downloadUrl, {
            headers: { Authorization: authToken },
            params: { bucketId, fileName },
            responseType: 'stream'
        });
        res.set({
            'Content-Type': response.headers['content-type'],
            'Content-Disposition': `attachment; filename="${path.basename(fileName)}"`
        });
        response.data.pipe(res);
    } catch (error) {
        console.error('Download failed:', error.response?.data || error.message);
        res.status(500).json({ error: 'Failed to download file' });
    }
});

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
